package erp.app.screens.orders

import erp.app.ui.BusyLabel
import erp.app.screens.voice.voiceClearance
import erp.app.screens.neworder.envelopeTarget
import erp.app.screens.neworder.slipTarget
import erp.app.ui.SegmentedColumn
import erp.app.ui.ledgerRow
import erp.app.ui.icons.Symbols
import erp.app.ui.Loading
import erp.app.ui.AppClock
import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import erp.app.ui.AlertDialog
import erp.app.ui.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import erp.app.ui.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import erp.app.ui.OutlinedButton
import androidx.compose.material3.Text
import erp.app.ui.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import erp.app.auth.LocalSession
import erp.app.config.House
import erp.app.data.ErpApi
import erp.app.data.LocalBook
import erp.app.data.rememberShelf
import erp.app.data.rememberShelfItem
import erp.app.data.rememberShelfStatus
import erp.app.data.Connection
import erp.app.nav.LocalNavigator
import erp.app.nav.ScreenActions
import erp.app.nav.ScreenTitle
import erp.app.ui.DateLeaf
import erp.app.ui.DestructiveFeedback
import erp.app.ui.FailureAlert
import erp.app.ui.HeroAmount
import erp.app.ui.LedgerHeading
import erp.app.ui.LocalNoteState
import erp.app.ui.ContactActions
import erp.app.ui.MineTag
import erp.app.ui.MoneyFeedback
import erp.app.ui.MoneyRow
import erp.app.ui.MoneySplit
import erp.app.ui.Monogram
import erp.app.ui.MonogramSize
import erp.app.ui.NotAvailableState
import erp.app.ui.Note
import erp.app.ui.rememberLocalChanges
import erp.app.ui.PaymentSheet
import erp.app.ui.PaymentText
import erp.app.ui.Pill
import erp.app.ui.ShelfState
import erp.app.ui.ShopDate
import erp.app.ui.StageTrack
import erp.app.ui.Tone
import erp.app.ui.color
import erp.app.ui.heroSheen
import erp.app.ui.isLargeText
import erp.app.ui.ledgerCard
import erp.app.ui.rememberHaptics
import erp.app.ui.theme.ErpColors
import erp.app.ui.theme.ErpType
import erp.app.ui.theme.TabularDigits
import erp.app.ui.zoomDestination
import erp.app.web.WebScreen
import erp.core.logic.OrderStage
import erp.core.logic.describeDelivery
import erp.core.logic.describeExchangeEntry
import erp.core.logic.isCredit
import erp.core.logic.isOwing
import erp.core.logic.orderExchanges
import erp.core.logic.orderTiming
import erp.core.logic.owesMoney
import erp.core.logic.pieceCounts
import erp.core.logic.stageOf
import erp.core.logic.PromiseState
import erp.core.logic.Money
import erp.core.logic.TcsCourier
import erp.core.models.TcsBooking
import erp.core.models.Invoice
import erp.core.models.Order
import erp.core.models.OrderStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.time.Instant

/**
 * One order (src/app/orders/[id]/page.tsx): who it is for, where it stands, its pieces with their karigars, and the
 * money. Setting the status, ticking a piece done, recording an advance, editing, finalizing, the slip, cancelling
 * or unlocking the invoice, refunding, deleting (behind the delete code), booking and tracking the courier and
 * sending the customer an update are native (OrderUndoSheets, OrderCourierSheet, BookTcsSheet, OrderTrackingCard,
 * OrderLeopardsSheet, OrderNotifySheet); giving a piece out is the Workshop's.
 *
 * The page reads as the ledger (reordered in the iPhone review of 2026-10-12): the hero card first (who it is for,
 * what is owed, when it was promised, how far it has come, how to reach them); the note and where it goes; the
 * online panel; the pieces, open ones first; the money as Total · Paid · Due with its breakdown folded; the
 * quieter facts last. The order's next step is the bar at its foot, as an invoice's Take payment is, with an
 * Advance beside it while the order is being made. Edit is on the bar above; the ⋮ menu keeps everything else,
 * the destructive moves last.
 */
@Composable
fun OrderScreen(id: String) {
    // New order is the ERP's own page until its group lands, and "/orders/" + "add" reaches this screen as an order id.
    if (id == "add") {
        WebScreen("/orders/add")
        return
    }
    ScreenTitle(id)
    val book = LocalBook.current
    val orders = rememberShelfStatus(book.orders)
    rememberShelf(book.invoices)
    rememberShelf(book.karigars)
    val connectionLost by Connection.isOffline.collectAsStateWithLifecycle()
    val order = rememberShelfItem(book.orders, id)
    erp.app.screens.voice.VoiceFocusEffect(order?.let { erp.app.screens.voice.VoiceFocus.order(it) })
    Box(Modifier.fillMaxSize().zoomDestination(OrderPaths.order(id))) {
        ShelfState(shape = erp.app.ui.SkeletonShape.Record, loaded = orders.loaded, error = orders.error, offline = orders.offline, connectionLost = connectionLost) {
            // Read through `items`: the shelf's lookup alone would not redraw on a change.
            if (order != null) Detail(order) else NotAvailableState("Order not found", why = "$id is not in the book.", icon = Symbols.ListAlt)
        }
    }
}

@Composable
private fun Detail(shelfOrder: Order) {
    val book = LocalBook.current
    val session = LocalSession.current
    val navigator = LocalNavigator.current
    val quick = erp.app.ui.rememberQuickPdf()
    val haptics = rememberHaptics()
    val scope = rememberCoroutineScope()
    val me by session.me.collectAsStateWithLifecycle()
    val role = me?.role ?: "none"
    val isOwner = role == "owner"
    val person = session.shop.person

    // What the person just did, until the books say so: a status or a tick leaves at once (Outbox).
    val localStatus = rememberLocalChanges<String, String>()
    val localDone = rememberLocalChanges<Int, Boolean>()
    // A TCS booking made or cancelled here shows at once; the books catch up (TcsCourier.withLocal drops each as the order carries it).
    var bookedNow by remember { mutableStateOf<TcsBooking?>(null) }
    var cancelledCn by remember { mutableStateOf<String?>(null) }
    val shownAt = remember(bookedNow, cancelledCn) { Instant.now().toString() }
    val order = TcsCourier.withLocal(OrdersLocal.shown(shelfOrder, localStatus["status"], localDone.entries.toMap()), bookedNow, cancelledCn, shownAt)
    LaunchedEffect(shelfOrder) {
        localStatus.reconcile { _, s -> OrdersLocal.statusAgrees(shelfOrder, s) }
        localDone.reconcile { i, d -> OrdersLocal.doneAgrees(shelfOrder, i, d) }
    }
    val note = LocalNoteState.current

    var advancing by remember { mutableStateOf(false) }
    var confirmCancel by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var undo by remember { mutableStateOf<OrderUndoAsk?>(null) }
    var booking by remember { mutableStateOf(false) }
    /** The older way to book, through Shopify and Universal Courier (owners). */
    var bookingViaShopify by remember { mutableStateOf(false) }
    /** The menu's Track: the Tracking card asks again and the page scrolls to it. */
    var trackRefresh by remember { mutableIntStateOf(0) }
    val listState = androidx.compose.foundation.lazy.rememberLazyListState()
    val mayBook = role == "owner" || role == "staff"
    var leopardsOpen by remember { mutableStateOf(false) }
    var notifying by remember { mutableStateOf(false) }
    var sendingToKarigar by remember { mutableStateOf(false) }
    /** The house's own Safepay link for what is owed (SafepayLinkSheet). */
    var safepay by remember { mutableStateOf<erp.app.screens.invoices.SafepayRequest?>(null) }
    /** The bar's Check transfer: the transfer's own sheet, as the online section's Transfer received opens it. */
    var checkingTransfer by remember { mutableStateOf(false) }
    /** What that sheet said once the transfer was booked. */
    var told by remember { mutableStateOf<OnlineTold?>(null) }
    // Counted so each event is felt once: money taken.
    var moneyTick by remember { mutableIntStateOf(0) }
    MoneyFeedback(moneyTick, null)

    val invoice: Invoice? = order.invoiceId?.takeIf { it.isNotEmpty() }?.let { rememberShelfItem(book.invoices, it) }
    // What the invoice still has owing, by the hub's own rule (isOwing), so the stage reads the same on both.
    val owed = invoice?.let { if (isOwing(it)) it.balanceDue else 0.0 } ?: 0.0
    val stage = OrdersLocal.stage(stageOf(shelfOrder, owed), OrdersLogic.hasInvoice(shelfOrder), localStatus["status"])
    val now = remember(order, invoice) { AppClock.now() }
    val customer = order.customerId?.takeIf { it.isNotEmpty() }?.let { rememberShelfItem(book.customers, it) }

    fun setStatus(status: String) {
        // `from`: the status the person saw when they chose, so a change queued offline and replayed later is refused if
        // the order moved meanwhile (machines/expected.ts), instead of landing over it.
        val from = order.status.rawValue
        localStatus["status"] = status
        if (status == "Cancelled") haptics.warning() else haptics.success()
        note.show(Note(OrdersLocal.said(status), order.id))
        ErpApi.shared.enqueue("setOrderStatus", mapOf("orderId" to order.id, "status" to status, "from" to from), "${order.id} status")
    }

    fun choose(status: String) {
        if (status == order.status.rawValue) return
        if (status == "Cancelled") confirmCancel = true else setStatus(status)
    }

    /** Owners tick a piece done; the last one finishes the order, and unticking a finished one sends it back to the karigars (the server works that out: lib/order-stage.ts). */
    fun tick(index: Int, done: Boolean) {
        localDone[index] = done
        haptics.success()
        ErpApi.shared.enqueue("setPieceDone", mapOf("orderId" to order.id, "index" to index, "done" to done), "${order.id} piece ${index + 1}")
    }

    /** The hub's step, less what the foot of this page should not offer: an invoice only while it is owed (a paid one is the money card's link), the transfer only to the accounts the server lets move it (lib/website/staff-gate.ts). */
    fun barStep(): OrderNextStep? {
        val step = OrdersLogic.nextStep(order, stage, owed) ?: return null
        return when (step) {
            is OrderNextStep.Invoice -> if (step.owed >= 1) step else null
            is OrderNextStep.CheckTransfer -> if (role == "owner" || role == "staff") step else null
            else -> step
        }
    }
    val step = barStep()
    erp.app.ui.QuickPdfBusy(quick)
    val offersAdvance = OrdersLogic.offersAdvance(order, stage, isOwner)

    fun run(step: OrderNextStep) {
        when (step) {
            // "Only once you see it in the bank": the sheet says what it books and what the customer is told.
            is OrderNextStep.CheckTransfer -> checkingTransfer = true
            OrderNextStep.GiveOut -> navigator.open(OrderPaths.giveOut(order.id))
            OrderNextStep.MarkReady -> setStatus("Completed")
            OrderNextStep.Finalize -> navigator.open(OrderPaths.finalize(order.id))
            is OrderNextStep.Invoice -> {}
        }
    }

    // Changing an order is an owner's, as in the browser, and only until it is invoiced (Unlock & edit is in the menu then).
    ScreenActions {
        if (isOwner && !OrdersLogic.hasInvoice(order)) {
            IconButton(onClick = { navigator.open(OrderPaths.edit(order.id)) }) { Icon(Symbols.Edit, "Edit order") }
        }
        MoreMenu(
            order, stage, step, isOwner, offersAdvance, false,
            onStatus = ::choose,
            onAdvance = { advancing = true },
            onFinalize = { navigator.open(OrderPaths.finalize(order.id)) },
            onSlip = { slipTarget(order.id).let { quick.share(it.path, it.fileName, it.title) } },
            onViewSlip = { navigator.open(OrderPaths.slip(order.id)) },
            onEnvelope = if (session.shop.orderEnvelope) {
                { envelopeTarget(order.id).let { quick.share(it.path, it.fileName, it.title) } }
            } else null,
            onMessage = { notifying = true },
            onSendToKarigar = { sendingToKarigar = true },
            safepayAsk = if (role == "owner" || role == "staff") erp.app.screens.invoices.SafepayRequests.forOrder(
                order, order.status.rawValue, invoice?.balanceDue ?: 0.0, customer,
            ) else null,
            onSafepay = { safepay = it },
            onTrack = {
                trackRefresh++
                scope.launch { listState.animateScrollToItem(trackingIndex(order, told != null)) }
            },
            onBook = { booking = true },
            mayBook = mayBook,
            onShippingSlip = TcsCourier.liveBooking(order)?.let { b -> { quick.share(TcsCourier.slipPath("order", order.id), TcsCourier.slipFileName(b.cn), "TCS ${b.cn}") } },
            onUndo = { undo = it },
            onWeb = { navigator.open(OrderPaths.orderPage(order.id)) },
            // Gold moves: Edit order (before an invoice) or Edit invoice (after), opened at the rates. Owners', as those are.
            onChangeRate = if (isOwner && !OrderActions.isClosed(order)) {
                { navigator.open(if (OrdersLogic.hasInvoice(order)) OrderPaths.invoice(order.invoiceId.orEmpty()) + "/edit?rates=1" else OrderPaths.changeRate(order.id)) }
            } else null,
        )
    }

    Column(Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(), // the 820 column is PlaceScreen's (readableWidth)
            state = listState,
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item("hero") { Hero(order, stage, now, owed, invoice, person) }
            if (noteText(order) != null) item("note") { NoteCard(order) }
            val t = told
            if (t != null) {
                item("told") {
                    Column(Modifier.ledgerCard()) {
                        OrdersStatusLine(if (t.ok) Symbols.CheckCircle else Symbols.Warning, t.words, if (t.ok) Tone.settled else Tone.owed)
                    }
                }
            }
            if (OrdersLogic.isOnline(order)) item("online") { OrderOnlineSection(order, leopards = { leopardsOpen = true }) }
            item("pieces") { Pieces(order, null, isOwner, onGiveOut = { navigator.open(OrderPaths.giveOut(order.id)) }, onTick = ::tick) }
            // Where the parcel is, once it has a number or Shopify has shipped it (owners and staff: the counter answers "where is my parcel").
            if (mayBook && TcsCourier.hasParcel(order)) {
                item("tracking") { OrderTrackingCard(order, trackRefresh, quick, onCancelled = { cancelledCn = it }) }
            }
            // What TCS charged to carry it: owners only.
            if (TcsCourier.showsCost(order.shippingCost, isOwner)) item("courierCost") { CourierCostCard(order, isOwner) }
            item("money") {
                if (OrdersLogic.hasInvoice(order)) InvoiceCard(order, invoice, owed, isOwner)
                else MoneyCard(order)
            }
            item("details") { Details(order, isOwner) }
        }
        ActionBar(order, stage, step, offersAdvance, false, onStep = ::run, onAdvance = { advancing = true })
    }

    if (advancing) {
        val balance = OrdersLogic.balance(order)
        // The note is the web's own default; it can be changed, and needs three characters (order-dialogs.tsx).
        PaymentSheet(
            title = "Record an advance",
            onDismiss = { advancing = false },
            onSave = { entry ->
                OrderAdvance.record(order, entry.amount, entry.method, entry.note, entry.exchanges)
                note.show(Note("Advance recorded", PaymentText.advanceSaid(entry.amount, entry.exchanges), peak = true))
                // PaymentSheet plays the success tap itself.
            },
            owed = if (owesMoney(balance)) balance else null,
            noteDefault = "Advance payment received",
            // Paid in full · 70% · 50% of the order's full amount, less what is in already (order-dialogs.tsx).
            shareTotal = erp.core.logic.Collect.orderFullTotal(order),
            sharePaid = erp.core.logic.Collect.orderFullTotal(order) - order.grandTotal,
            // Settle gives any remainder off the order's discount (OrderAdvance.settle).
            settle = if (erp.app.auth.LocalSession.current.isOwner) { entry, remainder ->
                OrderAdvance.settle(order, entry.amount, entry.method, entry.note, remainder)
                note.show(Note("Advance recorded", PaymentText.advanceSaid(entry.amount, emptyList()), peak = true))
            } else null,
        )
    }
    if (booking) {
        BookTcsSheet(
            order, isOwner,
            onDismiss = { booking = false },
            onShopify = { booking = false; bookingViaShopify = true },
            onBooked = { bookedNow = it },
        )
    }
    if (bookingViaShopify) OrderCourierSheet(order) { bookingViaShopify = false }
    if (leopardsOpen) OrderLeopardsSheet(order) { leopardsOpen = false }
    if (notifying) OrderNotifySheet(order, onDismiss = { notifying = false })
    if (sendingToKarigar) SendToKarigarSheet(order, onDismiss = { sendingToKarigar = false })
    safepay?.let { erp.app.screens.invoices.SafepayLinkSheet(it, onDismiss = { safepay = null }) }
    if (checkingTransfer) {
        OnlineMoveSheet(order, OnlineMoveKind.paid, onDismiss = { checkingTransfer = false }) { t ->
            told = t
            moneyTick++
        }
    }
    OrderUndoHost(undo) { undo = null }
    if (confirmCancel) {
        AlertDialog(
            onDismissRequest = { confirmCancel = false },
            title = { Text("Cancel order ${order.id}?") },
            text = { Text(OrdersLogic.cancelWords) },
            confirmButton = { TextButton(onClick = { confirmCancel = false; setStatus("Cancelled") }) { Text("Cancel order", color = Tone.problem.color()) } },
            dismissButton = { TextButton(onClick = { confirmCancel = false }) { Text("Keep it") } },
        )
    }
    FailureAlert(failure, onDismiss = { failure = null }, title = "Not changed")
}

/** The Tracking card's place in the list: after the hero, the note, what was just told, the online section and the pieces. */
private fun trackingIndex(order: Order, told: Boolean): Int =
    1 + (if (noteText(order) != null) 1 else 0) + (if (told) 1 else 0) + (if (OrdersLogic.isOnline(order)) 1 else 0) + 1

// MARK: Who, what is owed, when, how far

@Composable
private fun Hero(order: Order, stage: OrderStage, now: Instant, owed: Double, invoice: Invoice?, person: String?) {
    val phone = (order.customerContact ?: "").trim()
    Column(Modifier.heroSheen(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Who(order, phone, OrdersLogic.isMine(order, person))
        HeroFigure(order, stage, owed, invoice)
        PromiseRow(order, now)
        StandingRow(order, stage)
        // The one Contact row (ui/CustomerContact.kt): Call, WhatsApp, Message, the customer's order PDF from the shop's
        // line (never the workshop slip), More.
        val shop = erp.app.auth.LocalSession.current.shop
        val byCustomer = shop.invoiceByCustomer
        val name = (order.customerName ?: "").trim()
        // WhatsApp and Message open typed for where the order stands (ui/CustomerMessages.kt).
        val due = if (OrdersLogic.hasInvoice(order)) (invoice?.balanceDue ?: owed) else OrdersLogic.balance(order)
        erp.app.ui.CustomerContactActions(
            phone, customerId = order.customerId, customerName = order.customerName,
            doc = erp.app.ui.CustomerDoc(erp.app.ui.CustomerDoc.Kind.Order, order.id, order.items.size,
                if (byCustomer && name.isNotEmpty() && !erp.core.logic.isWalkInName(name)) "Order - $name.pdf" else "Order-${order.id}.pdf"),
            message = erp.app.ui.CustomerMessages.order(order, stage, due, shop.name),
        )
    }
}

@Composable
private fun Who(order: Order, phone: String, mine: Boolean) {
    val name = OrdersLogic.customerName(order)
    val online = OrdersLogic.isOnline(order)
    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.Top) {
        Monogram(name, size = MonogramSize.hero)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(name, style = ErpType.tileValue, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (phone.isNotEmpty() || online || mine) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (phone.isNotEmpty()) {
                        Text(
                            OrdersLogic.phoneWords(phone),
                            style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = TabularDigits),
                            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
                        )
                    }
                    if (online) OrdersOnlineBadge()
                    if (mine) MineTag()
                }
            }
            Text(caption(order), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/**
 * "ORD-12 · taken Tue 6 Oct 3:42 pm · by Sana": the order's number first, for finding it again; the time it was taken with the
 * date (owner, 2026-11-14: "so that we know what time that order was taken"; the ERP's screens only, never the bill or slip).
 * A record holding a date and no time (an import) gives no time rather than a made-up midnight.
 */
internal fun caption(order: Order): String {
    val parts = arrayListOf(order.id)
    val said = ShopDate.say(order.createdAt, withTime = order.createdAt.contains('T'))
    val relative = listOf("Today", "Yesterday", "Tomorrow").any { said == it || said.startsWith("$it ") }
    if (said.isNotEmpty()) parts.add("taken " + (if (relative) said.replaceFirstChar { it.lowercase() } else said))
    val by = order.takenBy
    if (!by.isNullOrEmpty()) parts.add("by $by")
    return parts.joinToString(" · ")
}

/** What is still owed, as the page's one big figure (amber), or Paid / In credit in a pill once nothing is. A cancelled or refunded order has no money left to say. */
@Composable
private fun HeroFigure(order: Order, stage: OrderStage, owed: Double, invoice: Invoice?) {
    if (stage == OrderStage.closed) return
    val due = if (OrdersLogic.hasInvoice(order)) (invoice?.balanceDue ?: owed) else OrdersLogic.balance(order)
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (due >= 1) {
            Text(
                "OWED",
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 0.6.sp),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            HeroAmount(due, tone = Tone.owed.color())
        } else if (isCredit(due)) {
            Pill("In credit", tone = Tone.credit)
            HeroAmount(-due, tone = Tone.credit.color())
        } else {
            Pill("Paid", tone = Tone.settled, icon = Symbols.Check)
        }
    }
}

/** The promised day as a leaf, and how it is going: red once late, amber on the day and inside the bench week (with "Urgent"), quiet once the order is finished (components/shared/promise-line.tsx). */
@Composable
private fun PromiseRow(order: Order, now: Instant) {
    val t = orderTiming(order, now)
    val p = OrdersLogic.promise(order, now)
    val tone = OrdersTone.promise(p)
    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        DateLeaf(t.due, tone = tone)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                OrdersLogic.promiseLine(order, now),
                style = MaterialTheme.typography.bodyMedium.copy(
                    fontWeight = if (tone == Tone.quiet) FontWeight.Normal else FontWeight.SemiBold, fontFeatureSettings = TabularDigits,
                ),
                color = if (tone == Tone.late) tone.color() else if (p.undated) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
            )
            if (p.urgent && t.state != PromiseState.late) Pill("Urgent", tone = Tone.owed)
        }
    }
}

/** Booked → Making → Ready → Invoiced; a cancelled or refunded order says so instead. The one place the stage is shown: the status is set from the ⋮ menu. */
@Composable
private fun StandingRow(order: Order, stage: OrderStage) {
    if (stage == OrderStage.closed) {
        Row { Pill(order.status.rawValue.ifEmpty { "Closed" }, tone = Tone.quiet) }
    } else {
        StageTrack(stage, labels = true)
    }
}

// MARK: The note and where it goes

private fun noteText(order: Order): String? = (order.notes ?: "").trim().ifEmpty { null }

@Composable
private fun NoteCard(order: Order) {
    val notes = noteText(order) ?: return
    val shipTo = describeDelivery(order.delivery)
    SegmentedColumn {
        Column(Modifier.ledgerRow(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            LabelLine("Note", Symbols.StickyNote2)
            androidx.compose.foundation.text.selection.SelectionContainer { Text(notes, style = MaterialTheme.typography.bodyMedium) }
        }
        if (shipTo.isNotEmpty()) {
            Column(Modifier.ledgerRow(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                LabelLine("Deliver to", Symbols.LocationOn)
                Text(shipTo.joinToString("\n"), style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@Composable
private fun LabelLine(text: String, icon: ImageVector) {
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(text, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

// MARK: Pieces

@Composable
private fun Pieces(order: Order, ticking: Int?, isOwner: Boolean, onGiveOut: () -> Unit, onTick: (Int, Boolean) -> Unit) {
    val book = LocalBook.current
    val karigars = rememberShelf(book.karigars)
    val invoiced = OrdersLogic.hasInvoice(order)
    val counts = pieceCounts(order.items)
    // Open pieces first; the finished ones follow, quieter. Each keeps its own index for the tick.
    val ordered = order.items.indices.filter { !order.items[it].isCompleted } + order.items.indices.filter { order.items[it].isCompleted }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        LedgerHeading("Pieces", count = counts.total, trailing = if (counts.total > 0) "${counts.done} of ${counts.total} done" else null)
        if (counts.total > 0) {
            LinearProgressIndicator(
                progress = { counts.done.toFloat() / counts.total.toFloat() },
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "${counts.done} of ${counts.total} pieces done" },
                color = if (counts.done == counts.total) Tone.settled.color() else ErpColors.accent,
                trackColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.3f),
            )
        }
        // Each piece is its own tile (the group's joints are the line between two), not a card with rules.
        SegmentedColumn {
            for ((n, i) in ordered.withIndex()) {
                val item = order.items[i]
                val kid = item.karigarId
                val name = if (OrdersLogic.hasKarigar(item) && kid != null) karigars.value.firstOrNull { it.id == kid }?.name ?: "Karigar $kid" else null
                OrderPieceRow(
                    index = i, item = item, karigar = name,
                    canTick = isOwner && OrdersLogic.canTickPieces(order), busy = ticking == i, showBreakdown = isOwner,
                    onTick = { done -> onTick(i, done) },
                    modifier = Modifier.ledgerRow(),
                )
            }
            if (order.items.isEmpty()) {
                Text("No pieces on this order.", Modifier.ledgerRow(), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (counts.unassigned > 0 && !invoiced) {
                TextButton(onClick = onGiveOut, Modifier.padding(horizontal = 8.dp), contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp)) {
                    Icon(Symbols.PersonAdd, null, Modifier.size(18.dp))
                    Text("Give out: ${counts.unassigned} without a karigar", Modifier.padding(start = 8.dp))
                }
            }
        }
    }
}

// MARK: Money, while it is the order's

@Composable
private fun MoneyCard(order: Order) {
    val subtotal = OrdersLogic.subtotal(order)
    val discount = OrdersLogic.discount(order)
    val delivery = OrdersLogic.delivery(order)
    val exchangeValue = OrdersLogic.exchangeValue(order)
    val lines = OrdersLogic.advanceLines(order)
    val exchanges = orderExchanges(order)
    val rates = OrdersLogic.rateLine(order)
    // One advance and no exchange is the split's Paid figure already; the line only says more than that.
    val showAdvance = order.advancePayment > 0 && (lines.size > 1 || exchangeValue > 0)
    val hasGoldLine = lines.any { it.gold.isNotEmpty() }
    var open by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        LedgerHeading("Money")
        Column(Modifier.ledgerCard(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            // The page's own sums, so the three always add up: the pieces less the discount, what has come in (the cash
            // advances and the gold taken in exchange: both are payment, decision "Exchange as cash"), and the balance
            // due (OrdersLogic.balance).
            MoneySplit(total = OrdersLogic.total(order), paid = order.advancePayment + exchangeValue, due = OrdersLogic.balance(order), paidLabel = "Paid")
            Row(
                Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp).clickable(onClickLabel = if (open) "Hide the breakdown" else "Show the breakdown") { open = !open },
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Breakdown", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium))
                Icon(if (open) Symbols.ExpandLess else Symbols.ExpandMore, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (open) {
                MoneyRow("Pieces", subtotal)
                if (delivery > 0) MoneyRow("Delivery", delivery, signed = true)
                if (discount > 0) MoneyRow("Discount", -discount, signed = true)
                if (showAdvance) MoneyRow("Advance paid", -order.advancePayment, signed = true)
                // Each advance with its day and how it was paid: these become the invoice's payments.
                if (lines.size > 1 || hasGoldLine) for (l in lines) AdvanceLineRow(l)
                if (exchangeValue > 0) MoneyRow("Taken in exchange", -exchangeValue, signed = true)
                for (e in exchanges) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(describeExchangeEntry(e), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (exchanges.size > 1) Text(Money.pkr(e.value), style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = TabularDigits), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                if (rates.isNotEmpty()) Text(rates, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                // The shop's margin: owners and staff, never a customer, never in a house that does not cost by gold, and
                // blurred until tapped (docs/decisions.md "Margin").
                if (OrdersLogic.marginIsOn(House.margin) && erp.app.auth.LocalSession.current.seesMoney) OrdersMarginRow(order)
            }
        }
    }
}

@Composable
private fun AdvanceLineRow(l: AdvanceLine) {
    val words = listOf(ShopDate.say(l.date), l.method, l.note).filter { it.isNotEmpty() }.joinToString(" · ")
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
            Text(words, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (l.amount > 0 || l.gold.isEmpty()) Text(Money.pkr(l.amount), style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = TabularDigits), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (l.gold.isNotEmpty()) Text(l.gold, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

// MARK: Invoiced: the order is locked, the money is the invoice's

@Composable
private fun InvoiceCard(order: Order, invoice: Invoice?, owed: Double, isOwner: Boolean) {
    val navigator = LocalNavigator.current
    val invoiceId = order.invoiceId ?: ""
    val rates = OrdersLogic.rateLine(order)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        LedgerHeading("Money")
        Column(Modifier.ledgerCard(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (invoice != null) MoneySplit(total = invoice.grandTotal, paid = invoice.amountPaid, due = invoice.balanceDue)
            if (rates.isNotEmpty()) Text(rates, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(
                Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp).clickable(onClickLabel = "Open invoice $invoiceId") { navigator.open(OrderPaths.invoice(invoiceId)) },
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Symbols.Description, null, Modifier.size(18.dp), tint = ErpColors.accent)
                Text("Invoiced · $invoiceId", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium), color = ErpColors.accent)
                if (owed >= 1) {
                    Text(
                        Money.pkr(owed) + " owed",
                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold, fontFeatureSettings = TabularDigits),
                        color = Tone.owed.color(),
                    )
                }
            }
        }
        Text(
            if (OrderActions.canUndoInvoice(order, isOwner)) "To change it, use Unlock & edit." else "The order is locked to its invoice.",
            Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

// MARK: Details: the quieter facts

/** Who it is for (their page), who took the order and how they found us; where it goes when there is no note card to hold that; and why it cannot be deleted, when it cannot. */
@Composable
private fun Details(order: Order, isOwner: Boolean) {
    val navigator = LocalNavigator.current
    val cid = order.customerId ?: ""
    val by = order.takenBy ?: ""
    val shipTo = if (noteText(order) == null) describeDelivery(order.delivery) else emptyList()
    val blocked = if (isOwner) OrderActions.deleteBlocked(order) else null
    val parcel = if (erp.core.logic.ShopifyOrders.isShopify(order)) erp.core.logic.ShopifyDelivery.line(order) else null
    if (cid.isEmpty() && by.isEmpty() && order.source == null && shipTo.isEmpty() && blocked == null && parcel == null) return
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        LedgerHeading("Details")
        Column(Modifier.ledgerCard(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (parcel != null) OrdersLabeled("Delivery", parcel)
            if (cid.isNotEmpty()) {
                Row(Modifier.fillMaxWidth().defaultMinSize(minHeight = 32.dp).clickable(onClickLabel = "Open the customer") { navigator.open(OrderPaths.customer(cid)) }) {
                    OrdersLabeled("Customer", OrdersLogic.customerName(order), Modifier.weight(1f))
                }
            }
            if (by.isNotEmpty()) OrdersLabeled("Taken by", by)
            order.source?.let { OrdersLabeled("Found us via", OrdersLogic.sourceLabel(it)) }
            if (shipTo.isNotEmpty()) OrdersLabeled("Deliver to", shipTo.joinToString("\n"))
        }
        if (blocked != null) Text(blocked, Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

// MARK: The bar: the next step

/**
 * The order's next step at the foot of the page (OrdersLogic.nextStep, as the hub's card has it), as an invoice's
 * Take payment: one filled button, and an Advance beside it while the order is being made (owners). Nothing for a
 * cancelled or refunded order, or for one invoiced and paid. The buttons sit side by side where they fit and stack
 * where they do not (large text), with their words whole.
 */
@Composable
private fun ActionBar(
    order: Order,
    stage: OrderStage,
    step: OrderNextStep?,
    advance: Boolean,
    updatingStatus: Boolean,
    onStep: (OrderNextStep) -> Unit,
    onAdvance: () -> Unit,
) {
    if (stage == OrderStage.closed || (step == null && !advance)) return
    val navigator = LocalNavigator.current
    val prominent = ButtonDefaults.buttonColors(containerColor = ErpColors.accent, contentColor = ErpColors.onAccent)
    val buttons: @Composable (Modifier) -> Unit = { m ->
        if (step != null) {
            Button(
                onClick = { if (step is OrderNextStep.Invoice) navigator.open(OrderPaths.invoice(step.id)) else onStep(step) },
                enabled = !updatingStatus || step is OrderNextStep.Invoice,
                modifier = m.defaultMinSize(minHeight = 52.dp), colors = prominent,
            ) {
                BusyLabel(updatingStatus && step == OrderNextStep.MarkReady) {
                    Icon(stepIcon(step), null, Modifier.size(18.dp))
                    Text(step.title, Modifier.padding(start = 8.dp))
                }
            }
            if (advance) {
                OutlinedButton(
                    onClick = onAdvance, modifier = m.defaultMinSize(minHeight = 52.dp).semantics { contentDescription = "Record an advance" },
                ) {
                    Icon(Symbols.Payments, null, Modifier.size(18.dp))
                    Text("Advance", Modifier.padding(start = 8.dp))
                }
            }
        } else {
            Button(onClick = onAdvance, modifier = m.defaultMinSize(minHeight = 52.dp), colors = prominent) {
                Icon(Symbols.Payments, null, Modifier.size(18.dp))
                Text("Record an advance", Modifier.padding(start = 8.dp))
            }
        }
    }
    // A bottom bar is its own tone (surfaceContainer), not a rule over the page.
    Column(Modifier.fillMaxWidth().voiceClearance().background(MaterialTheme.colorScheme.surfaceContainer).padding(horizontal = 16.dp, vertical = 8.dp)) {
        if (isLargeText()) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) { buttons(Modifier.fillMaxWidth()) }
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) { buttons(Modifier.weight(1f)) }
        }
    }
}

// MARK: The ⋮ menu

/**
 * The ⋮ menu in groups: Status, Share, Shipping, More, then what undoes or deletes. The bar's own moves (Advance,
 * Make invoice) are not repeated here.
 */
@Composable
private fun MoreMenu(
    order: Order,
    stage: OrderStage,
    step: OrderNextStep?,
    isOwner: Boolean,
    barOffersAdvance: Boolean,
    updatingStatus: Boolean,
    onStatus: (String) -> Unit,
    onAdvance: () -> Unit,
    onFinalize: () -> Unit,
    onSlip: () -> Unit,
    onViewSlip: () -> Unit,
    onEnvelope: (() -> Unit)?,
    onMessage: () -> Unit,
    onSendToKarigar: () -> Unit,
    safepayAsk: erp.app.screens.invoices.SafepayRequest?,
    onSafepay: (erp.app.screens.invoices.SafepayRequest) -> Unit,
    onTrack: () -> Unit,
    onBook: () -> Unit,
    mayBook: Boolean,
    onShippingSlip: (() -> Unit)?,
    onUndo: (OrderUndoAsk) -> Unit,
    onWeb: () -> Unit,
    onChangeRate: (() -> Unit)? = null,
) {
    var open by remember { mutableStateOf(false) }
    val showAdvance = isOwner && OrdersLogic.canAdvance(order) && !(stage != OrderStage.closed && barOffersAdvance)
    val showFinalize = !OrdersLogic.hasInvoice(order) && (order.status == OrderStatus.completed || order.status == OrderStatus.inProgress) && step != OrderNextStep.Finalize
    val tcs = OrderActions.tcsConsignment(order)
    val canBook = OrderActions.canBookTcs(order, mayBook)
    val canUndo = OrderActions.canUndoInvoice(order, isOwner)
    val canRefund = OrderActions.canRefund(order, isOwner)
    val canDelete = OrderActions.canDelete(order, isOwner)
    fun item(text: String, icon: ImageVector, destructive: Boolean = false, enabled: Boolean = true, onClick: () -> Unit): @Composable () -> Unit = {
        DropdownMenuItem(
            text = { Text(text, color = if (destructive) Tone.problem.color() else androidx.compose.ui.graphics.Color.Unspecified) },
            leadingIcon = { Icon(icon, null, tint = if (destructive) Tone.problem.color() else MaterialTheme.colorScheme.onSurfaceVariant) },
            enabled = enabled,
            onClick = { open = false; onClick() },
        )
    }
    Box {
    IconButton(onClick = { open = true }) { Icon(Symbols.MoreVert, "More") }
    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
        val choices = OrdersLogic.statusChoices(order)
        if (choices.size > 1) MenuHeader("Status")
        for (s in if (choices.size > 1) choices else emptyList()) {
            DropdownMenuItem(
                text = { Text(OrdersLogic.statusLabel(s)) },
                leadingIcon = if (s == order.status.rawValue) ({ Icon(Symbols.Check, "Current status") }) else null,
                enabled = !updatingStatus,
                onClick = { open = false; onStatus(s) },
            )
        }
        if (showAdvance || showFinalize) {
            HorizontalDivider()
            if (showAdvance) item("Record an advance", Symbols.Payments, onClick = onAdvance)()
            if (showFinalize) item("Make invoice", Symbols.Description, onClick = onFinalize)()
        }
        HorizontalDivider()
        MenuHeader("Share")
        // The workshop slip: straight to the share sheet (Print, WhatsApp, Files); View slip opens it for looking.
        item("Print or share slip", Symbols.Print, onClick = onSlip)()
        item("View slip", Symbols.PictureAsPdf, onClick = onViewSlip)()
        // The envelope's sheet alone, straight to the share sheet like the slip (Taheri; off where the house has no envelope).
        if (onEnvelope != null) item("Print envelope", Symbols.Print, onClick = onEnvelope)()
        item("Message the customer", Symbols.Chat, onClick = onMessage)()
        item("Send to karigar", Symbols.Send, onClick = onSendToKarigar)()
        // A card payment link for what is owed (owners and the counter); the ERP records the money when it is paid.
        if (safepayAsk != null) item("Safepay link", Symbols.CreditCard) { onSafepay(safepayAsk) }()
        if ((tcs != null && mayBook) || onShippingSlip != null || canBook) {
            HorizontalDivider()
            MenuHeader("Shipping")
            if (tcs != null && mayBook) item("Track $tcs", Symbols.Inventory2, onClick = onTrack)()
            if (onShippingSlip != null) item("Shipping slip", Symbols.Print, onClick = onShippingSlip)()
            if (canBook) item("Book courier", Symbols.LocalShipping, onClick = onBook)()
        }
        HorizontalDivider()
        MenuHeader("More")
        if (onChangeRate != null) item("Change rate", Symbols.Percent, onClick = onChangeRate)()
        if (canUndo) item("Unlock & edit", Symbols.LockOpen) { onUndo(OrderUndo.unlockAndEdit(order)) }()
        // Anything else the page has.
        item("Open in the ERP", Symbols.Public, onClick = onWeb)()
        if (canUndo || canRefund || canDelete) {
            HorizontalDivider()
            if (canUndo) item("Cancel invoice", Symbols.Undo, destructive = true) { onUndo(OrderUndo.undoInvoice(order)) }()
            if (canRefund) item("Refund order", Symbols.Undo, destructive = true) { onUndo(OrderUndo.refund(order)) }()
            if (canDelete) item("Delete order", Symbols.Delete, destructive = true) { onUndo(OrderUndo.delete(order)) }()
        }
    }
    }
}

@Composable
private fun MenuHeader(text: String) {
    Text(
        text, Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
