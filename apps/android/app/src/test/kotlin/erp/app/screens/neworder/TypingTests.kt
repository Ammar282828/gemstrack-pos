package erp.app.screens.neworder

import android.os.Looper
import erp.core.entry.NewOrderDraft
import erp.core.entry.NewOrderPieceDraft
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration
import kotlin.test.assertEquals

// Feel of the app (decisions.md): a key redraws the box, not the form. The draft takes every key at once (a save,
// Start over or the keep on leaving reads it), and only telling the form waits for the pause.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class TypingTests {
    private fun holder(): Pair<DraftHolder, NewOrderPieceDraft> {
        val d = NewOrderDraft.fresh()
        val p = NewOrderPieceDraft()
        d.pieces.add(p)
        return DraftHolder(d) to p
    }

    @Test fun aKeyReachesTheDraftAtOnceAndTheFormAfterThePause() {
        val (h, p) = holder()
        val before = h.stamp
        h.typePiece(p.id) { making = "1" }
        h.typePiece(p.id) { making = "12" }
        h.type { discount = "500" }
        assertEquals("12", h.now.pieces.single().making, "a save reads what was typed, with no wait")
        assertEquals("500", h.now.discount)
        assertEquals(before, h.stamp, "the form is not redrawn per key")
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(TYPING_PAUSE_MS))
        assertEquals(before + 1, h.stamp, "one redraw for the burst")
    }

    @Test fun aChangeFromOutsideTellsAtOnceAndTakesTheWaitingKeysWithIt() {
        val (h, p) = holder()
        val before = h.stamp
        h.typePiece(p.id) { weight = "5" }
        h.editPiece(p.id) { wastage = "12" }
        assertEquals(before + 1, h.stamp)
        assertEquals("5", h.now.pieces.single().weight)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(TYPING_PAUSE_MS * 2))
        assertEquals(before + 1, h.stamp, "the waiting tell was folded into the edit's")
    }
}
