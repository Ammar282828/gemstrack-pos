import SwiftUI
import ERPCore

// A customer's store credit, wherever the customer is in front of someone (web components/customer/store-credit-notice.tsx,
// decision "Store credit"): New sale and New order as soon as they are picked (with Use it: the held rate into the rate
// boxes and the credit onto the bill as its exchange line), their page, and the invoice the credit came from. Owners only:
// `store_credits` is not on staff's server list, as on the web, where staff's Firestore cannot read it either.

@MainActor
enum StoreCredits {
    /// The shelf, asked for once it is needed. Not from inside the drawing itself: the next turn of the main loop, so a
    /// card in an empty Form section (which no `.task` would reach) still fills once credits arrive.
    @discardableResult
    static func start(_ book: Book) -> Bool {
        if !book.storeCredits.loaded { Task { @MainActor in book.storeCredits.need() } }
        return true
    }

    /// One customer's open credits, oldest first. The bills are read only when the customer has a credit at all, so a
    /// form drawing for anyone else costs nothing.
    static func open(for customerId: String?, book: Book) -> [CreditState] {
        guard let customerId, !customerId.isEmpty else { return [] }
        let mine = book.storeCredits.items.filter { $0.customerId == customerId }
        guard !mine.isEmpty else { return [] }
        return openCreditsFor(customerId, credits: mine, invoices: book.invoices.items.map(CreditBill.init),
                              orders: book.orders.items.map(CreditBill.init))
    }

    /// Every credit taken from one invoice, open or spent.
    static func from(invoice id: String, book: Book) -> [CreditState] {
        let mine = book.storeCredits.items.filter { $0.fromInvoiceId == id }
        guard !mine.isEmpty else { return [] }
        let invoices = book.invoices.items.map(CreditBill.init), orders = book.orders.items.map(CreditBill.init)
        return mine.map { creditState($0, invoices: invoices, orders: orders) }
    }

    /// "15 Dec 2026" for a yyyy-mm-dd day.
    static func day(_ ymd: String?) -> String {
        guard let ymd, !ymd.isEmpty else { return "" }
        let said = ShopDate.say(ymd + "T12:00:00+05:00")
        return said.isEmpty ? ymd : said
    }

    /// "Store credit on this sale": what Use it did, for the form's note.
    static func usedNote(_ s: CreditState, bill: String) -> Note {
        let held = heldRatesLine(s.credit.rates)
        var detail = held.isEmpty ? "" : "Priced at \(held). "
        detail += "\(creditLineDescription(s.credit.fromInvoiceId)) takes \(Money.pkr(s.left)) off; anything over stays as their credit."
        return Note(title: "Store credit on this \(bill)", detail: detail)
    }
}

/// One credit: what is left, the rate held, where it came from and when they are coming; Use it on a form.
struct StoreCreditCard: View {
    let state: CreditState
    /// New sale / New order: hold the rate and put the credit on this bill.
    var onUse: ((CreditState) -> Void)?
    /// This bill already carries the credit.
    var used = false

    private var c: StoreCredit { state.credit }

    private var origin: String {
        var s = "\(c.reason.isEmpty ? "Held for them" : c.reason). From \(c.fromInvoiceId), \(StoreCredits.day(c.givenOn))"
        if let come = c.comeAfter, !come.isEmpty { s += " · coming after \(StoreCredits.day(come))" }
        if !state.uses.isEmpty { s += " · \(Money.pkr(state.used)) used on \(state.uses.map(\.bill).joined(separator: ", "))" }
        return s
    }

    var body: some View {
        let rates = heldRatesLine(c.rates)
        HStack(alignment: .top, spacing: pt(10)) {
            Image(systemName: "wallet.bifold")
                .foregroundStyle(Tone.credit.ink)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: pt(3)) {
                Text("Store credit \(Money.pkr(state.left))" + (rates.isEmpty ? "" : " · \(rates) held"))
                    .font(.house(.subheadline).weight(.semibold))
                    .monospacedDigit()
                Text(origin)
                    .font(.house(.caption))
                    .foregroundStyle(.secondary)
                if !rates.isEmpty {
                    Text("Price their next piece at \(rates), whatever the day’s rate.")
                        .font(.house(.caption))
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let onUse {
                if used {
                    Text("On this bill")
                        .font(.house(.caption).weight(.semibold))
                        .foregroundStyle(.secondary)
                } else {
                    Button("Use it") { onUse(state) }
                        .buttonStyle(.borderedProminent)
                        .moneyTapSize()
                }
            }
        }
        .padding(pt(12))
        .background(Tone.credit.color.opacity(0.1), in: .rect(cornerRadius: Radius.tile, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// Every open credit of one customer, as cards; nothing for staff, a walk-in, or a customer with none.
struct StoreCreditNotice: View {
    let customerId: String?
    var onUse: ((CreditState) -> Void)?
    /// The credits the bill already carries as an exchange line.
    var usedIds: Set<String> = []

    @Environment(Book.self) private var book
    @Environment(Session.self) private var session

    var body: some View {
        Group {
            if session.isOwner {
                let _ = StoreCredits.start(book)
                let open = StoreCredits.open(for: customerId, book: book)
                ForEach(open) { s in
                    StoreCreditCard(state: s, onUse: onUse, used: usedIds.contains(s.credit.id))
                }
            }
        }
    }
}

/// On the invoice a credit came from: the bill stands as it was, the pieces are back, the money is held.
struct CreditFromInvoiceNotice: View {
    let invoiceId: String

    @Environment(Book.self) private var book
    @Environment(Session.self) private var session

    var body: some View {
        Group {
            if session.isOwner {
                let _ = StoreCredits.start(book)
                ForEach(StoreCredits.from(invoice: invoiceId, book: book)) { s in
                    StoreCreditCard(state: s)
                }
            }
        }
    }
}
