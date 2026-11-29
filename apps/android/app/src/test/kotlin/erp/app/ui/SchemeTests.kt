package erp.app.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import com.materialkolor.hct.Hct
import erp.app.config.Business
import erp.app.ui.theme.ErpScheme
import erp.app.ui.theme.ToneColors
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

// Material You (docs/features/android-app.md "Material You"): the scheme grown from a business's colour, and the meaning-colours on it.
// Plain Kotlin, no device: the contrast every word is read at is the thing that must not slip when a palette changes.

class SchemeTests {
    private val taheri = Business.Palette(Business.Side("#85652A", "#F4F1EB", "#FFFFFF", "#FFFFFF", "#FFFFFF"), Business.Side("#CFAA62", "#0A1111", "#132020", "#0A1111", "#1A2828"))
    private val mina = Business.Palette(Business.Side("#8B1E2D", "#F8F1EE", "#FFFFFF", "#FFFFFF", "#FFFFFF"), Business.Side("#E8A5AE", "#140B0B", "#241416", "#2A1416", "#2E1B1E"))

    private fun contrast(a: Color, b: Color): Double {
        val hi = maxOf(a.luminance(), b.luminance()).toDouble()
        val lo = minOf(a.luminance(), b.luminance()).toDouble()
        return (hi + 0.05) / (lo + 0.05)
    }

    private fun hue(c: Color) = Hct.fromInt(c.toArgb()).hue

    @Test fun theSeedIsTheBusinessColourThatCarriesAHue() {
        // Each house's light accent since the palette re-cut (2026-11-20): both carry a hue (tone 25 and up).
        assertEquals(0xFF85652A.toInt(), ErpScheme.seedOf(taheri))
        assertEquals(0xFF8B1E2D.toInt(), ErpScheme.seedOf(mina))
        // A light accent too dark to carry a hue gives way to the dark one.
        val nearBlack = Business.Palette(mina.light.copy(accent = "#1A0508"), mina.dark)
        assertEquals(0xFFE8A5AE.toInt(), ErpScheme.seedOf(nearBlack))
        assertEquals(ErpScheme.FallbackSeed, ErpScheme.seedOf(null))
    }

    @Test fun eachBusinessKeepsItsOwnHue() {
        val gold = ErpScheme.colors(ErpScheme.seedOf(taheri), dark = false).primary
        val pink = ErpScheme.colors(ErpScheme.seedOf(mina), dark = false).primary
        assertTrue(hue(gold) in 55.0..100.0, "gold hue ${hue(gold)}")
        assertTrue(hue(pink) > 330.0 || hue(pink) < 25.0, "pink hue ${hue(pink)}")
    }

    @Test fun theSchemeReadsInLightAndDark() {
        for (palette in listOf(taheri, mina)) for (dark in listOf(false, true)) {
            val s = ErpScheme.colors(ErpScheme.seedOf(palette), dark)
            assertTrue(contrast(s.onSurface, s.surface) >= 7.0, "words on the page")
            assertTrue(contrast(s.onSurface, s.surfaceContainer) >= 7.0, "words on a card")
            assertTrue(contrast(s.onSurfaceVariant, s.surfaceContainer) >= 4.5, "quiet words on a card")
            assertTrue(contrast(s.onPrimary, s.primary) >= 4.5, "a filled button's words")
            assertTrue(contrast(s.onPrimaryContainer, s.primaryContainer) >= 4.5, "a hero card's words")
            assertTrue(contrast(s.primary, s.surface) >= 3.0, "the accent on the page")
        }
    }

    @Test fun everyToneIsReadableOnTheSurfacesItSitsOn() {
        for (palette in listOf(taheri, mina)) for (dark in listOf(false, true)) {
            val s = ErpScheme.colors(ErpScheme.seedOf(palette), dark)
            val tones = ToneColors.of(s, dark)
            for (t in Tone.entries) {
                val r = tones[t]
                for (ground in listOf(s.surface, s.surfaceContainer, s.primaryContainer)) {
                    assertTrue(contrast(r.ink, ground) >= 4.5, "$t words on a surface (dark=$dark): ${contrast(r.ink, ground)}")
                }
                assertTrue(contrast(r.onContainer, r.container) >= 4.5, "$t pill words (dark=$dark)")
            }
        }
    }

    @Test fun lateStaysRedWhateverTheBusinessColour() {
        for (palette in listOf(taheri, mina)) for (dark in listOf(false, true)) {
            val s = ErpScheme.colors(ErpScheme.seedOf(palette), dark)
            val late = ToneColors.of(s, dark)[Tone.late].ink
            assertTrue(hue(late) in 15.0..40.0, "late hue ${hue(late)}")
            assertEquals(ToneColors.of(s, dark)[Tone.late].ink, ToneColors.of(s, dark)[Tone.problem].ink)
        }
    }
}
