import XCTest
@testable import ERPCore

/// src/lib/store-credit.test.ts, case for case.
final class StoreCreditTests: XCTestCase {
    private let credit = StoreCredit(id: "SC-INV-000100", customerId: "cust-1", customerName: "A Customer", amount: 1_000_000,
                                     rates: ["goldRatePerGram21k": 30_000], fromInvoiceId: "INV-000100", fromOrderId: "ORD-000050",
                                     reason: "Pieces returned", givenOn: "2026-01-01", comeAfter: "2026-02-01")

    private func line(_ value: Double) -> (description: String, value: Double) { (creditLineDescription(credit.fromInvoiceId), value) }

    func testNamesTheInvoiceItCameFromOnTheExchangeLine() {
        XCTAssertEqual(creditLineDescription(credit.fromInvoiceId), "Store credit · INV-000100")
        XCTAssertTrue(spendsCredit(line(1).description, credit.fromInvoiceId))
        XCTAssertTrue(spendsCredit("store credit INV-000100 (returned)", credit.fromInvoiceId))
        XCTAssertFalse(spendsCredit("Store credit · INV-000101", credit.fromInvoiceId))
        XCTAssertFalse(spendsCredit("33g 21k", credit.fromInvoiceId))
    }

    func testIsFullyOpenUntilABillCarriesIt() {
        let s = creditState(credit, invoices: [CreditBill(id: "INV-000100", exchanges: [("33g 21k", 800_000)])], orders: [])
        XCTAssertEqual(s.used, 0); XCTAssertEqual(s.left, 1_000_000); XCTAssertTrue(s.open)
    }

    func testIsUsedByAnInvoiceLineAndClosesWhenNothingIsLeft() {
        let s = creditState(credit, invoices: [CreditBill(id: "INV-000600", exchanges: [line(1_000_000)])], orders: [])
        XCTAssertEqual(s.used, 1_000_000); XCTAssertEqual(s.left, 0); XCTAssertFalse(s.open)
    }

    func testKeepsWhatASmallerBillDidNotUse() {
        let s = creditState(credit, invoices: [CreditBill(id: "INV-000600", exchanges: [line(500_000)])], orders: [])
        XCTAssertEqual(s.used, 500_000); XCTAssertEqual(s.left, 500_000); XCTAssertTrue(s.open)
    }

    func testCountsAnOrderOnceWhetherOrNotItIsInvoicedYet() {
        let order = CreditBill(id: "ORD-000300", exchanges: [line(1_000_000)])
        XCTAssertEqual(creditState(credit, invoices: [], orders: [order]).used, 1_000_000)
        let invoice = CreditBill(id: "INV-000700", exchanges: [line(1_000_000)], sourceOrderId: "ORD-000300")
        XCTAssertEqual(creditState(credit, invoices: [invoice], orders: [order]).used, 1_000_000)
    }

    func testGivesTheCreditBackWhenTheBillIsRefundedOrTheOrderCancelled() {
        XCTAssertEqual(creditState(credit, invoices: [CreditBill(id: "INV-000600", live: false, exchanges: [line(1_000_000)])], orders: []).left, 1_000_000)
        XCTAssertEqual(creditState(credit, invoices: [], orders: [CreditBill(id: "ORD-000300", live: false, exchanges: [line(1_000_000)])]).left, 1_000_000)
    }

    func testACreditClosedByHandIsNoLongerOffered() {
        let closed = StoreCredit(id: credit.id, customerId: "cust-1", customerName: "A Customer", amount: 1_000_000, rates: credit.rates,
                                 fromInvoiceId: "INV-000100", reason: "Pieces returned", givenOn: "2026-01-01", closed: true)
        XCTAssertTrue(openCreditsFor("cust-1", credits: [closed], invoices: [], orders: []).isEmpty)
        XCTAssertEqual(openCreditsFor("cust-1", credits: [credit], invoices: [], orders: []).count, 1)
        XCTAssertTrue(openCreditsFor("cust-2", credits: [credit], invoices: [], orders: []).isEmpty)
        XCTAssertTrue(openCreditsFor(nil, credits: [credit], invoices: [], orders: []).isEmpty)
    }

    func testReadsTheHeldRate() {
        XCTAssertEqual(heldRatesLine(credit.rates), "21k at 30,000/g")
    }

    func testDecodesADocument() throws {
        let c = try XCTUnwrap(DocJSON.decode(StoreCredit.self, id: "SC-1", data: [
            "customerId": "cust-1", "customerName": "A", "amount": 5000, "rates": ["goldRatePerGram21k": 30000],
            "fromInvoiceId": "INV-1", "reason": "Back", "givenOn": "2026-12-15", "closed": ["on": "2026-12-20"],
        ]))
        XCTAssertEqual(c.rates["goldRatePerGram21k"], 30_000)
        XCTAssertTrue(c.closed)
    }
}
