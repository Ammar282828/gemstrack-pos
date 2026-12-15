package erp.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import erp.app.auth.LocalSession
import erp.app.data.LocalBook
import erp.app.data.rememberShelf
import erp.app.ui.icons.Symbols
import erp.core.logic.Money
import erp.core.logic.StoreCredits
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

// Store credit with a held rate (store-credit-notice.tsx; owner, 2026-12-15): a returned piece's money held for a named
// customer at the rate they were promised, shown wherever the customer is in front of someone. Owners only: staff have
// no reach to `store_credits`, as on the web.

/** Every credit with what is used and left, read off the bills on file; empty for anyone but an owner. */
@Composable
fun rememberCreditStates(): List<StoreCredits.State> {
    if (!LocalSession.current.isOwner) return emptyList()
    val book = LocalBook.current
    val credits by rememberShelf(book.storeCredits)
    val invoices by rememberShelf(book.invoices)
    val orders by rememberShelf(book.orders)
    return remember(credits, invoices, orders) { credits.map { StoreCredits.state(it, invoices, orders) } }
}

/** One customer's open credits, oldest first. */
@Composable
fun rememberOpenCredits(customerId: String?): List<StoreCredits.State> {
    if (customerId.isNullOrEmpty() || !LocalSession.current.isOwner) return emptyList()
    val book = LocalBook.current
    val credits by rememberShelf(book.storeCredits)
    val invoices by rememberShelf(book.invoices)
    val orders by rememberShelf(book.orders)
    return remember(customerId, credits, invoices, orders) { StoreCredits.openFor(customerId, credits, invoices, orders) }
}

object StoreCreditWords {
    private val dayFormat = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH)

    fun day(iso: String?): String = iso?.takeIf { it.isNotBlank() }?.let { runCatching { LocalDate.parse(it).format(dayFormat) }.getOrDefault(it) } ?: ""

    /** "Store credit PKR 1,00,000 · 21k at 30,000/g held". */
    fun title(s: StoreCredits.State): String {
        val rates = StoreCredits.heldRatesLine(s.credit)
        return "Store credit ${Money.pkr(s.left)}" + if (rates.isNotEmpty()) " · $rates held" else ""
    }

    /** "Bangles returned. From INV-000100, 15 Dec 2026 · coming after 10 Jan 2027 · PKR 40,000 used on INV-000200". */
    fun detail(s: StoreCredits.State): String = buildString {
        val c = s.credit
        if (c.reason.isNotBlank()) append(c.reason.trim().trimEnd('.')).append(". ")
        append("From ").append(c.fromInvoiceId)
        day(c.givenOn).takeIf { it.isNotEmpty() }?.let { append(", ").append(it) }
        day(c.comeAfter).takeIf { it.isNotEmpty() }?.let { append(" · coming after ").append(it) }
        if (s.uses.isNotEmpty()) append(" · ${Money.pkr(s.used)} used on ").append(s.uses.joinToString(", ") { it.bill })
    }

    fun ratesNote(s: StoreCredits.State): String? =
        StoreCredits.heldRatesLine(s.credit).takeIf { it.isNotEmpty() }?.let { "Price their next piece at $it, whatever the day's rate." }
}

/**
 * One credit: what is left and the rate held, where it came from and when they will come. [onUse] (New sale, New
 * order) holds the rate and puts the credit on the bill; [used] says this bill already carries it.
 */
@Composable
fun StoreCreditCard(state: StoreCredits.State, modifier: Modifier = Modifier, onUse: (() -> Unit)? = null, used: Boolean = false) {
    Row(
        modifier.fillMaxWidth().background(Tone.credit.container(), RoundedCornerShape(16.dp)).padding(horizontal = 14.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(Symbols.Payments, null, Modifier.size(20.dp).padding(top = 2.dp), tint = Tone.credit.color())
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(StoreCreditWords.title(state), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Text(StoreCreditWords.detail(state), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            StoreCreditWords.ratesNote(state)?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (onUse != null) {
            if (used) OutlinedButton(onClick = {}, enabled = false) { Text("On this bill") }
            else FilledTonalButton(onClick = onUse) { Text("Use it") }
        }
    }
}
