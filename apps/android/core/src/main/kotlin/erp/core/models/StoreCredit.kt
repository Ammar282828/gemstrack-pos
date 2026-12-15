package erp.core.models

import erp.core.Container
import erp.core.Decodable

/**
 * A returned piece's money held for a named customer at the rate they were promised (Firestore `store_credits`,
 * src/lib/store-credit.ts `StoreCredit`; owner, 2026-12-15). Made by hand for now; `closed` ends one given back in cash.
 */
data class StoreCredit(
    val id: String,
    val customerId: String,
    val customerName: String,
    val customerContact: String? = null,
    /** Whole rupees held. */
    val amount: Double,
    /** Per-gram rates the next purchase is priced at, by field (`goldRatePerGram21k` …). */
    val rates: Map<String, Double>,
    /** The invoice it came from, also the name its exchange line carries. */
    val fromInvoiceId: String,
    val fromOrderId: String? = null,
    val reason: String,
    /** yyyy-mm-dd. */
    val givenOn: String,
    /** yyyy-mm-dd: when the customer said they would come. */
    val comeAfter: String? = null,
    /** Closed by hand: yyyy-mm-dd, with a note. */
    val closedOn: String? = null,
    val closedNote: String? = null,
) {
    val closed: Boolean get() = closedOn != null

    companion object : Decodable<StoreCredit> {
        override fun fromMap(m: Map<String, Any?>): StoreCredit {
            val c = Container(m)
            val rates = (m["rates"] as? Map<*, *>).orEmpty().mapNotNull { (k, v) ->
                val n = (v as? Number)?.toDouble() ?: (v as? String)?.toDoubleOrNull()
                if (k is String && n != null && n.isFinite()) k to n else null
            }.toMap()
            val closed = m["closed"] as? Map<*, *>
            return StoreCredit(
                id = c.string("id", ""),
                customerId = c.string("customerId", ""),
                customerName = c.string("customerName", ""),
                customerContact = c.string("customerContact"),
                amount = c.double("amount", 0.0),
                rates = rates,
                fromInvoiceId = c.string("fromInvoiceId", ""),
                fromOrderId = c.string("fromOrderId"),
                reason = c.string("reason", ""),
                givenOn = c.string("givenOn", ""),
                comeAfter = c.string("comeAfter")?.takeIf { it.isNotBlank() },
                closedOn = closed?.let { (it["on"] as? String) ?: "" },
                closedNote = closed?.get("note") as? String,
            )
        }
    }
}
