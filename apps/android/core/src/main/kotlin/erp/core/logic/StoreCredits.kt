package erp.core.logic

import erp.core.models.ExchangeEntry
import erp.core.models.Invoice
import erp.core.models.InvoiceStatus
import erp.core.models.Order
import erp.core.models.OrderStatus
import erp.core.models.StoreCredit
import erp.core.entry.NewOrderDraft
import erp.core.entry.NewOrderExchangeDraft
import erp.core.entry.SaleDraft
import erp.core.entry.SaleExchangeRow
import kotlin.math.roundToLong

/**
 * Store credit with a held rate (src/lib/store-credit.ts). What is used is read off the bills, never written: the
 * exchange lines `Store credit · <invoice>` on invoices not refunded and orders neither cancelled nor refunded (an
 * invoiced order is counted once, on its invoice). A deleted bill gives the credit back.
 */
object StoreCredits {
    const val COLLECTION = "store_credits"

    /** The words on the exchange line that spends this credit. */
    fun lineDescription(c: StoreCredit): String = "Store credit · ${c.fromInvoiceId}"

    private val LINE = Regex("^store credit\\b", RegexOption.IGNORE_CASE)

    fun spends(e: ExchangeEntry?, c: StoreCredit): Boolean =
        e != null && LINE.containsMatchIn(e.description.trim()) && e.description.contains(c.fromInvoiceId)

    data class Use(val bill: String, val amount: Double)

    data class State(val credit: StoreCredit, val used: Double, val left: Double, val uses: List<Use>, val open: Boolean)

    private fun liveInvoice(s: InvoiceStatus?) = s?.rawValue != "Refunded" && s?.rawValue != "Cancelled"
    private fun liveOrder(s: OrderStatus) = s.rawValue != "Refunded" && s.rawValue != "Cancelled"

    fun uses(c: StoreCredit, invoices: List<Invoice>, orders: List<Order>): List<Use> {
        val out = mutableListOf<Use>()
        val invoiced = HashSet<String>()
        for (inv in invoices) {
            if (inv.id == c.fromInvoiceId) continue
            inv.sourceOrderId?.let { invoiced.add(it) }
            if (!liveInvoice(inv.status)) continue
            val amount = inv.exchanges.filter { spends(it, c) }.sumOf { if (it.value.isFinite()) it.value else 0.0 }
            if (amount > 0) out.add(Use(inv.id, amount))
        }
        for (o in orders) {
            if (o.id in invoiced || !liveOrder(o.status)) continue
            val amount = o.exchanges.filter { spends(it, c) }.sumOf { if (it.value.isFinite()) it.value else 0.0 }
            if (amount > 0) out.add(Use(o.id, amount))
        }
        return out
    }

    fun state(c: StoreCredit, invoices: List<Invoice>, orders: List<Order>): State {
        val u = uses(c, invoices, orders)
        val used = u.sumOf { it.amount }
        val left = maxOf(0.0, (c.amount - used).roundToLong().toDouble())
        return State(c, used, left, u, open = !c.closed && left > 0)
    }

    /** A customer's open credits, oldest first. */
    fun openFor(customerId: String?, credits: List<StoreCredit>, invoices: List<Invoice>, orders: List<Order>): List<State> {
        if (customerId.isNullOrEmpty()) return emptyList()
        return credits.filter { it.customerId == customerId }
            .map { state(it, invoices, orders) }
            .filter { it.open }
            .sortedBy { it.credit.givenOn }
    }

    /** Held-rate fields, coarsest karat first, with their karat words. */
    val KARATS: List<Pair<String, String>> = listOf(
        "goldRatePerGram24k" to "24k", "goldRatePerGram22k" to "22k", "goldRatePerGram21k" to "21k", "goldRatePerGram18k" to "18k",
    )

    /** The held rates with a figure: (field, karat word, rate). */
    fun heldRates(c: StoreCredit): List<Triple<String, String, Double>> =
        KARATS.mapNotNull { (f, k) -> c.rates[f]?.takeIf { it > 0 }?.let { Triple(f, k, it) } }

    /** "21k at 30,000/g" (each held rate, joined). */
    fun heldRatesLine(c: StoreCredit): String =
        heldRates(c).joinToString(", ") { (_, k, r) -> "$k at ${Money.grouped(r.roundToLong().toDouble())}/g" }

    /** A rate as its box shows it: whole rupees without a fraction. */
    private fun box(v: Double): String = if (v == Math.floor(v)) v.roundToLong().toString() else v.toString()

    /** Whether one of these exchange lines already spends this credit (the bill carries it). */
    fun onBill(descriptions: List<String>, c: StoreCredit): Boolean =
        descriptions.any { spends(ExchangeEntry(description = it, value = 0.0), c) }

    /**
     * Use it on a New order (order-form.tsx `applyStoreCredit`): the held rates into the order's rate boxes, kept so
     * today's rates do not replace them, and what is left of the credit as an exchange line, once.
     */
    fun applyToOrder(d: NewOrderDraft, s: State) {
        for ((field, _, rate) in heldRates(s.credit)) d.rates[field] = box(rate)
        if (heldRates(s.credit).isNotEmpty()) d.ratesSeeded = true
        if (!onBill(d.exchanges.map { it.description }, s.credit)) {
            val kept = d.exchanges.filter { it.description.isNotBlank() || it.value.isNotBlank() }.toMutableList()
            kept.add(NewOrderExchangeDraft(ExchangeRow(description = lineDescription(s.credit), value = box(s.left), valueTyped = true)))
            d.exchanges = kept
        }
    }

    /**
     * Use it on a New sale (sale-page.tsx `applyStoreCredit`): the held rates into the sale's rate boxes and the
     * credit's line on the bill. Answers the boxes set, which the screen holds so a saved sale never makes them the
     * shop's rate.
     */
    fun applyToSale(d: SaleDraft, s: State): Map<String, String> {
        val set = LinkedHashMap<String, String>()
        for ((field, _, rate) in heldRates(s.credit)) {
            val input = RateInputKey.values().firstOrNull { it.rateKey.name == field } ?: continue
            set[input.name] = box(rate)
        }
        d.rates.putAll(set)
        if (!onBill(d.exchanges.map { it.description }, s.credit)) {
            val kept = d.exchanges.filter { !it.isBlank }.toMutableList()
            kept.add(SaleExchangeRow(ExchangeRow(description = lineDescription(s.credit), value = box(s.left), valueTyped = true)))
            d.exchanges = kept
        }
        return set
    }

    /** The note after Use it: "Priced at 21k at 30,000/g. Store credit · INV-… takes PKR X off; anything over stays as their credit." */
    fun usedNote(s: State): String = listOfNotNull(
        heldRatesLine(s.credit).takeIf { it.isNotEmpty() }?.let { "Priced at $it." },
        "${lineDescription(s.credit)} takes ${Money.pkr(s.left)} off; anything over stays as their credit.",
    ).joinToString(" ")
}
