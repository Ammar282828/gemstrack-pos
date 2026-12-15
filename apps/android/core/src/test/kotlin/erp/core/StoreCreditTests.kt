package erp.core

import erp.core.logic.StoreCredits
import erp.core.models.Invoice
import erp.core.models.Order
import erp.core.models.StoreCredit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

// store-credit.test.ts's cases: used is read off the bills' exchange lines.
class StoreCreditTests {
    private val credit = StoreCredit.fromMap(mapOf(
        "id" to "C1", "customerId" to "cust1", "customerName" to "Ali", "amount" to 100_000,
        "rates" to mapOf("goldRatePerGram21k" to 30_000, "goldRatePerGram24k" to 0),
        "fromInvoiceId" to "INV-000100", "reason" to "Bangles returned", "givenOn" to "2026-12-15", "comeAfter" to "2027-01-10",
    ))

    private fun inv(id: String, value: Double, status: String? = null, sourceOrderId: String? = null, desc: String = "Store credit · INV-000100") =
        DocJSON.decode<Invoice>(id, buildMap {
            put("customerName", "Ali"); put("grandTotal", 0); put("amountPaid", 0); put("items", emptyList<Any>())
            put("exchanges", listOf(mapOf("description" to desc, "value" to value)))
            status?.let { put("status", it) }; sourceOrderId?.let { put("sourceOrderId", it) }
        })

    private fun order(id: String, value: Double, status: String = "In Progress") = DocJSON.decode<Order>(id, mapOf(
        "customerName" to "Ali", "status" to status, "items" to emptyList<Any>(),
        "exchanges" to listOf(mapOf("description" to "Store credit · INV-000100", "value" to value)),
    ))

    @Test fun usedIsReadOffTheBills() {
        val s = StoreCredits.state(credit, listOf(inv("INV-000200", 40_000.0)), listOf(order("ORD-1", 10_000.0)))
        assertEquals(50_000.0, s.used)
        assertEquals(50_000.0, s.left)
        assertTrue(s.open)
        assertEquals("21k at 30,000/g", StoreCredits.heldRatesLine(credit))
        assertEquals("Store credit · INV-000100", StoreCredits.lineDescription(credit))
    }

    @Test fun refundedCancelledAndInvoicedOrdersDoNotCountTwice() {
        val s = StoreCredits.state(
            credit,
            listOf(inv("INV-000201", 40_000.0, status = "Refunded"), inv("INV-000202", 30_000.0, sourceOrderId = "ORD-2")),
            listOf(order("ORD-2", 30_000.0, "Completed"), order("ORD-3", 20_000.0, "Cancelled")),
        )
        assertEquals(30_000.0, s.used)
        assertEquals(listOf("INV-000202"), s.uses.map { it.bill })
    }

    @Test fun spentOrClosedIsNotOpenAndOtherLinesDoNotSpend() {
        assertFalse(StoreCredits.state(credit, listOf(inv("INV-000203", 120_000.0)), emptyList()).open)
        assertEquals(0.0, StoreCredits.state(credit, listOf(inv("INV-000204", 5_000.0, desc = "Old 22k ring")), emptyList()).used)
        val closed = StoreCredit.fromMap(mapOf("id" to "C2", "customerId" to "cust1", "amount" to 5_000, "fromInvoiceId" to "INV-1", "givenOn" to "2026-12-01", "closed" to mapOf("on" to "2026-12-14")))
        assertTrue(closed.closed)
        assertEquals(listOf("C1"), StoreCredits.openFor("cust1", listOf(credit, closed), emptyList(), emptyList()).map { it.credit.id })
        assertTrue(StoreCredits.openFor(null, listOf(credit), emptyList(), emptyList()).isEmpty())
    }

    @Test fun useItHoldsTheRateAndPutsTheLineOnOnce() {
        val st = StoreCredits.state(credit, listOf(inv("INV-000200", 40_000.0)), emptyList())
        val o = erp.core.entry.NewOrderDraft.fresh()
        StoreCredits.applyToOrder(o, st)
        StoreCredits.applyToOrder(o, st)
        assertEquals("30000", o.rates["goldRatePerGram21k"])
        assertTrue(o.ratesSeeded)
        assertEquals(listOf("Store credit · INV-000100" to "60000"), o.exchanges.map { it.description to it.value })
        val sale = erp.core.entry.SaleDraft()
        val held = StoreCredits.applyToSale(sale, st)
        StoreCredits.applyToSale(sale, st)
        assertEquals(mapOf("gold21k" to "30000"), held)
        assertEquals("30000", sale.rates["gold21k"])
        assertEquals(listOf("Store credit · INV-000100"), sale.exchanges.map { it.description })
        assertEquals("Priced at 21k at 30,000/g. Store credit · INV-000100 takes PKR 60,000 off; anything over stays as their credit.", StoreCredits.usedNote(st))
    }

    // sale-value.ts isSale: a sale handed back for store credit is no sale until the credit is spent.
    @Test fun anInvoiceReturnedToCreditIsNoSale() {
        assertTrue(erp.core.logic.isSale(inv("INV-000300", 1.0)))
        assertFalse(erp.core.logic.isSale(inv("INV-000301", 1.0, status = "Refunded")))
        val back = DocJSON.decode<Invoice>("INV-000100", mapOf("customerName" to "Ali", "grandTotal" to 100_000, "amountPaid" to 100_000, "items" to emptyList<Any>(), "returnedToCredit" to "C1"))
        assertEquals("C1", back.returnedToCredit)
        assertFalse(erp.core.logic.isSale(back))
        assertFalse(erp.core.logic.isSale(null))
    }
}
