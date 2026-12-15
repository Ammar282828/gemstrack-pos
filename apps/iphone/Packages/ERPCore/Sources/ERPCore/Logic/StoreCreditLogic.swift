import Foundation

// Store credit with a held rate (src/lib/store-credit.ts, decision "Store credit"). The credit goes on the new bill as
// an exchange line, `Store credit · <invoice>`, never as a payment: the money came in the day it was paid, so a payment
// would count it as cash a second time. What is used is read off the bills, not written separately: the exchange lines
// that name the credit, on invoices not refunded and orders neither cancelled nor refunded (an order's line is its
// invoice's line once it is invoiced, so it is counted once).

/// A bill as the rule reads it: its id, whether it still stands, its exchange lines, and the order it came from.
public struct CreditBill {
    public let id: String
    public let live: Bool
    public let exchanges: [(description: String, value: Double)]
    public let sourceOrderId: String?

    public init(id: String, live: Bool = true, exchanges: [(description: String, value: Double)], sourceOrderId: String? = nil) {
        self.id = id
        self.live = live
        self.exchanges = exchanges
        self.sourceOrderId = sourceOrderId
    }

    public init(_ inv: Invoice) {
        self.init(id: inv.id, live: inv.status != .refunded,
                  exchanges: inv.exchanges.map { ($0.description, $0.value) }, sourceOrderId: inv.sourceOrderId)
    }

    public init(_ o: Order) {
        self.init(id: o.id, live: o.status != .cancelled && o.status != .refunded,
                  exchanges: o.exchanges.map { ($0.description, $0.value) })
    }
}

/// The words on the exchange line that spends this credit.
public func creditLineDescription(_ fromInvoiceId: String) -> String { "Store credit · \(fromInvoiceId)" }

/// Whether an exchange line's words spend this credit ("Store credit …" naming its invoice).
public func spendsCredit(_ description: String, _ fromInvoiceId: String) -> Bool {
    let d = description.trimmingCharacters(in: .whitespacesAndNewlines)
    guard d.lowercased().hasPrefix("store credit"), !fromInvoiceId.isEmpty else { return false }
    // `\b` after "store credit": the next character is not a letter, digit or underscore.
    let rest = d.dropFirst("store credit".count)
    if let next = rest.first, next.isLetter || next.isNumber || next == "_" { return false }
    return d.contains(fromInvoiceId)
}

public struct CreditUse: Equatable {
    public let bill: String
    public let amount: Double
}

public struct CreditState: Identifiable {
    public let credit: StoreCredit
    public let used: Double
    /// Never below 0.
    public let left: Double
    public let uses: [CreditUse]
    public let open: Bool
    public var id: String { credit.id }
}

/// Where the credit has gone: each bill's line (invoices, and orders not invoiced yet).
public func creditUses(_ c: StoreCredit, invoices: [CreditBill], orders: [CreditBill]) -> [CreditUse] {
    var out: [CreditUse] = []
    var invoiced = Set<String>()
    for inv in invoices where inv.id != c.fromInvoiceId {
        if let o = inv.sourceOrderId { invoiced.insert(o) }
        guard inv.live else { continue }
        let amount = inv.exchanges.filter { spendsCredit($0.description, c.fromInvoiceId) }.reduce(0) { $0 + $1.value }
        if amount > 0 { out.append(CreditUse(bill: inv.id, amount: amount)) }
    }
    for o in orders where !invoiced.contains(o.id) && o.live {
        let amount = o.exchanges.filter { spendsCredit($0.description, c.fromInvoiceId) }.reduce(0) { $0 + $1.value }
        if amount > 0 { out.append(CreditUse(bill: o.id, amount: amount)) }
    }
    return out
}

public func creditState(_ c: StoreCredit, invoices: [CreditBill], orders: [CreditBill]) -> CreditState {
    let uses = creditUses(c, invoices: invoices, orders: orders)
    let used = uses.reduce(0) { $0 + $1.amount }
    let left = max(0, JS.round(c.amount - used))
    return CreditState(credit: c, used: used, left: left, uses: uses, open: !c.closed && left > 0)
}

/// A customer's open credits, oldest first.
public func openCreditsFor(_ customerId: String?, credits: [StoreCredit], invoices: [CreditBill], orders: [CreditBill]) -> [CreditState] {
    guard let customerId, !customerId.isEmpty else { return [] }
    return credits.filter { $0.customerId == customerId }
        .map { creditState($0, invoices: invoices, orders: orders) }
        .filter(\.open)
        .sorted { $0.credit.givenOn < $1.credit.givenOn }
}

/// The held rates the rule knows, settings name → karat word, strongest first (lib/store-credit.ts KARAT).
public let HELD_RATE_FIELDS: [(field: String, karat: String, box: RateInputKey)] = [
    ("goldRatePerGram24k", "24k", .gold24k), ("goldRatePerGram22k", "22k", .gold22k),
    ("goldRatePerGram21k", "21k", .gold21k), ("goldRatePerGram18k", "18k", .gold18k),
]

/// Each held rate, as (settings name, rate box, per gram).
public func heldRateEntries(_ rates: [String: Double]) -> [(field: String, box: RateInputKey, rate: Double)] {
    HELD_RATE_FIELDS.compactMap { f in
        guard let v = rates[f.field], v > 0 else { return nil }
        return (f.field, f.box, v)
    }
}

/// "21k at 30,000/g" (each held rate, joined).
public func heldRatesLine(_ rates: [String: Double]) -> String {
    HELD_RATE_FIELDS.compactMap { f -> String? in
        guard let v = rates[f.field], v > 0 else { return nil }
        return "\(f.karat) at \(Money.grouped(JS.round(v)))/g"
    }.joined(separator: ", ")
}

/// Whether an invoice counts as a sale (lib/analytics/sale-value.ts `isSale`). A refunded one does not; nor does one handed
/// back for store credit (`returnedToCredit`; the owner, 2026-12-15: "right now they have technically not bought anything …
/// when they buy the new thing, the credit will be used and that can be added to revenue"). The money it took still came
/// in on its day: Cash In and Today's cash keep it.
public func isSale(_ inv: Invoice) -> Bool { inv.status != .refunded && inv.returnedToCredit == nil }
