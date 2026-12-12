import Foundation

// The quick amounts beside "Amount received" (src/lib/pay-shares.ts; owner, 2026-12-12: "keep a paid in full option.
// Also have a paid 70% and 50% button"): Paid in full is the balance; 70% and 50% are that share of the bill's full
// amount, less what has been paid already, so "50%" on a bill half paid offers nothing. Whole rupees. A share that would
// clear the balance is Paid in full, so it is not offered twice; one already reached is not offered at all.

public struct PayShare: Equatable, Sendable {
    public enum Key: String, Sendable { case full, seventy = "70", fifty = "50" }
    public let key: Key
    public let label: String
    public let amount: Double

    public init(key: Key, label: String, amount: Double) {
        self.key = key
        self.label = label
        self.amount = amount
    }
}

public let PAY_SHARES: [Double] = [0.7, 0.5]

/// `total` is the bill's full amount, `paid` what is in already, `balance` what is still due.
public func payShares(total: Double, paid: Double, balance: Double) -> [PayShare] {
    let due = rupees(balance)
    guard due > 0 else { return [] }
    var out = [PayShare(key: .full, label: "Paid in full", amount: due)]
    let whole = rupees(total)
    let already = max(0, rupees(paid))
    for p in PAY_SHARES {
        let amount = rupees(whole * p) - already
        if amount > 0 && amount < due {
            out.append(PayShare(key: p == 0.7 ? .seventy : .fifty, label: "\(Int((p * 100).rounded()))%", amount: amount))
        }
    }
    return out
}
