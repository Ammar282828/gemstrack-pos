import XCTest
@testable import ERPCore

/// src/lib/pay-shares.test.ts, case for case.
final class PaySharesTests: XCTestCase {
    func testOffersTheBalanceAndSharesOfTheWholeBillOnAnUnpaidOne() {
        XCTAssertEqual(payShares(total: 215_550, paid: 0, balance: 215_550), [
            PayShare(key: .full, label: "Paid in full", amount: 215_550),
            PayShare(key: .seventy, label: "70%", amount: 150_885),
            PayShare(key: .fifty, label: "50%", amount: 107_775),
        ])
    }

    func testTakesWhatIsPaidOffEachShareAndDropsAShareAlreadyReached() {
        // 1,00,000 paid of 2,00,000: 70% is 40,000 more; 50% is reached.
        XCTAssertEqual(payShares(total: 200_000, paid: 100_000, balance: 100_000), [
            PayShare(key: .full, label: "Paid in full", amount: 100_000),
            PayShare(key: .seventy, label: "70%", amount: 40_000),
        ])
    }

    func testOffersNothingOnAPaidBillOrOneInCredit() {
        XCTAssertEqual(payShares(total: 50_000, paid: 50_000, balance: 0), [])
        XCTAssertEqual(payShares(total: 50_000, paid: 60_000, balance: -10_000), [])
    }
}
