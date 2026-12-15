import Foundation

/// One store credit (src/lib/store-credit.ts `StoreCredit`, Firestore `store_credits`): a returned piece's money held for
/// a named customer, with the rate they were promised, until they come back for something else (decision "Store credit").
public struct StoreCredit: Decodable, Identifiable, Hashable {
    public let id: String
    public let customerId: String
    public let customerName: String
    public let customerContact: String?
    /// Whole rupees held for the customer.
    public let amount: Double
    /// The rates the next purchase is priced at, per gram, by settings name (`goldRatePerGram21k`…).
    public let rates: [String: Double]
    /// The invoice it came from: also the name the exchange line carries.
    public let fromInvoiceId: String
    public let fromOrderId: String?
    /// In the shop's words: what was returned, and what the amount is made of.
    public let reason: String
    /// yyyy-mm-dd: the day it was given.
    public let givenOn: String
    /// yyyy-mm-dd: when the customer said they would come; optional.
    public let comeAfter: String?
    /// Closed by hand (given back in cash, or written off): no longer offered.
    public let closed: Bool

    private enum K: String, CodingKey {
        case id, customerId, customerName, customerContact, amount, rates, fromInvoiceId, fromOrderId, reason, givenOn, comeAfter, closed
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        id = c.string(.id) ?? ""
        customerId = c.string(.customerId, default: "")
        customerName = c.string(.customerName, default: "")
        customerContact = c.string(.customerContact)
        amount = c.double(.amount, default: 0)
        rates = c.stringMap(.rates).compactMapValues { Double($0) }.filter { $0.value > 0 }
        fromInvoiceId = c.string(.fromInvoiceId, default: "")
        fromOrderId = c.string(.fromOrderId)
        reason = c.string(.reason, default: "")
        givenOn = c.string(.givenOn, default: "")
        comeAfter = c.string(.comeAfter)
        closed = c.contains(.closed) && ((try? c.decodeNil(forKey: .closed)) == false)
    }

    /// For tests and previews.
    public init(id: String, customerId: String, customerName: String, amount: Double, rates: [String: Double],
                fromInvoiceId: String, fromOrderId: String? = nil, reason: String, givenOn: String, comeAfter: String? = nil,
                closed: Bool = false, customerContact: String? = nil) {
        self.id = id
        self.customerId = customerId
        self.customerName = customerName
        self.customerContact = customerContact
        self.amount = amount
        self.rates = rates
        self.fromInvoiceId = fromInvoiceId
        self.fromOrderId = fromOrderId
        self.reason = reason
        self.givenOn = givenOn
        self.comeAfter = comeAfter
        self.closed = closed
    }
}
