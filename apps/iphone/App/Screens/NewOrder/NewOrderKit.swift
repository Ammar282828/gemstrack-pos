import SwiftUI
#if canImport(UIKit)
import UIKit
#endif
import ERPCore

// Three small controls the order form's views share, and the size box.

// MARK: Wide windows

/// A form column no wider than `maxWidth` on an iPad's wide window, centred in the room it is given (the editor side of
/// TransactionWorkspace, a pushed piece page). The margin goes into the safe area so a Form keeps scrolling edge to edge;
/// a phone and a compact iPad window are never touched.
private struct FormColumn: ViewModifier {
    var maxWidth: CGFloat
    @Environment(\.wideLayout) private var wideLayout
    @State private var width: CGFloat = 0

    func body(content: Content) -> some View {
        // The same form whatever the window: only the margin changes. Choosing between two (`if wideLayout`) made a new
        // form, and lost the box being typed in, whenever the choice flipped.
        content
            .safeAreaPadding(.horizontal, wideLayout ? max(0, ((width - maxWidth) / 2).rounded()) : 0)
            .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { now in
                if now != width { width = now }
            }
    }
}

extension View {
    func formColumn(_ maxWidth: CGFloat = 680) -> some View { modifier(FormColumn(maxWidth: maxWidth)) }
}

/// What the shop calls the device in its hand in a sentence ("kept on this phone", "kept on this Mac").
enum OrderDevice {
    static var word: String {
        #if os(macOS)
        return "Mac"
        #else
        return "phone"
        #endif
    }
}

// MARK: Controls

/// A quick choice (7d, 10d, 14d): a bordered chip (glass stays off list rows), the selected one prominent.
struct NewOrderChip: View {
    let title: String
    let on: Bool
    let action: () -> Void

    var body: some View {
        if on {
            Button(title, action: action).buttonStyle(.borderedProminent)
        } else {
            Button(title, action: action).buttonStyle(.bordered)
        }
    }
}

/// A labelled number box: blank for 0, the decimal pad, figures lined up on the right. A sum of money
/// (`rupees`) takes the number pad and whole rupees only (owner, 2026-10-17: "there should be no decimals");
/// weights, rates and percentages keep their decimals.
struct NewOrderNumberRow: View {
    let title: String
    @Binding var text: String
    var prompt = ""
    var unit: String?
    var rupees = false

    var body: some View {
        LabeledContent(title) {
            HStack(spacing: pt(4)) {
                // Typed into the box, handed to the form at a pause (TypedField): a key here no longer redraws the
                // whole form, its totals and an iPad's summary beside it.
                TypedField(title, text: $text, prompt: prompt, clean: rupees ? PaymentText.whole : nil)
                    .keyboardType(rupees ? .numberPad : .decimalPad)
                    .multilineTextAlignment(.trailing)
                    .monospacedDigit()
                if let unit {
                    Text(unit).foregroundStyle(.secondary)
                }
            }
        }
    }
}

extension View {
    /// Kept only until Stock's forms (outside this group) move to `keyboardDone()`; it is the kit's Done.
    func newOrderKeyboardDone() -> some View { keyboardDone() }
}

/// One size box: type it (an off-scale size is allowed), or pick from the scale.
struct NewOrderSizeField: View {
    let title: String
    let options: [String]
    @Binding var value: String

    var body: some View {
        LabeledContent(title) {
            HStack(spacing: pt(6)) {
                TextField("Size", text: $value, prompt: Text("Optional"))
                    .multilineTextAlignment(.trailing)
                    .monospacedDigit()
                Menu {
                    Button("No size") { value = "" }
                    ForEach(options, id: \.self) { option in
                        Button(option) { value = option }
                    }
                } label: {
                    Image(systemName: "chevron.up.chevron.down").font(.house(.footnote))
                }
            }
        }
    }
}

// MARK: Keystrokes

/// A section that is drawn again only when what it reads changes (`key`), not at every key typed in another field. The
/// content still writes through the bindings it captured. Use as `Sliced(key) { … }.equatable()`.
struct Sliced<Key: Equatable, Content: View>: View, Equatable {
    let key: Key
    let content: () -> Content

    init(_ key: Key, @ViewBuilder content: @escaping () -> Content) {
        self.key = key
        self.content = content
    }

    static func == (lhs: Sliced<Key, Content>, rhs: Sliced<Key, Content>) -> Bool { lhs.key == rhs.key }

    var body: some View { content() }
}

/// Keys typed into a TypedField that the form has not been handed yet. A save, the app going to the background, or
/// anything else that reads the whole form first asks for them (`flush`), so nothing typed in the last moment is left out.
/// Only ever touched from the screens (the main thread).
enum PendingTyping {
    private static var waiting: [UUID: () -> Void] = [:]

    static func hold(_ id: UUID, _ handOver: @escaping () -> Void) { waiting[id] = handOver }
    static func done(_ id: UUID) { waiting[id] = nil }

    /// Every box still holding keys hands them to its form now. True when one did (the form's figures are then new).
    @discardableResult
    static func flush() -> Bool {
        guard !waiting.isEmpty else { return false }
        let all = waiting
        waiting = [:]
        for handOver in all.values { handOver() }
        return true
    }
}

/// A text box that keeps what is typed in its own state and hands it to the form about 250 ms after the last key (at
/// once on Return, when focus leaves, when the box goes away, and on `PendingTyping.flush()`), so the form does not
/// redraw at every key. On an iPad the order and sale forms redrew everything at each key (every section, the totals,
/// the summary column beside the form, the toolbar): typing quickly fell behind and the form stopped answering (owner,
/// 2026-12-03). A change made from outside (a chip, a suggestion tapped) replaces what is typed. `clean` keeps the
/// text to a shape as it is typed (whole rupees).
struct TypedField: View {
    let title: String
    @Binding var text: String
    /// The grey words in an empty box; nil shows the title there, as a TextField does.
    var prompt: String?
    var axis: Axis = .horizontal
    var lines: ClosedRange<Int>?
    var clean: ((String) -> String)?

    @State private var typed = ""
    @State private var started = false
    /// Keys are waiting to be handed over. Only then is the form's binding touched as the box goes, so a row taken off
    /// the form (its binding gone with it) is never written to.
    @State private var dirty = false
    @State private var pending: Task<Void, Never>?
    @State private var id = UUID()
    @FocusState private var focused: Bool

    init(_ title: String, text: Binding<String>, prompt: String? = nil, axis: Axis = .horizontal,
         lines: ClosedRange<Int>? = nil, clean: ((String) -> String)? = nil) {
        self.title = title
        self._text = text
        self.prompt = prompt
        self.axis = axis
        self.lines = lines
        self.clean = clean
    }

    var body: some View {
        field
            .focused($focused)
            .onAppear {
                typed = text
                started = true
            }
            .onChange(of: typed) { _, now in
                guard started else { return }
                if let clean {
                    let kept = clean(now)
                    if kept != now { typed = kept; return }
                }
                guard now != text else {
                    pending?.cancel()
                    PendingTyping.done(id)
                    dirty = false
                    return
                }
                dirty = true
                // What a flush hands over is this very text, whatever this view's copy holds by then.
                let box = $text
                PendingTyping.hold(id) { if box.wrappedValue != now { box.wrappedValue = now } }
                pending?.cancel()
                pending = Task {
                    try? await Task.sleep(for: .milliseconds(250))
                    if !Task.isCancelled { commit() }
                }
            }
            .onChange(of: text) { _, now in
                // The form changed it (a chip, a pick, a flush): what is shown follows, and nothing typed is left waiting.
                if now != typed {
                    pending?.cancel()
                    PendingTyping.done(id)
                    dirty = false
                    typed = now
                }
            }
            .onChange(of: focused) { _, now in if !now { commit() } }
            .onSubmit { commit() }
            .onDisappear { commit() }
    }

    @ViewBuilder
    private var field: some View {
        if let lines {
            TextField(title, text: $typed, prompt: Text(prompt ?? title), axis: axis).lineLimit(lines)
        } else {
            TextField(title, text: $typed, prompt: Text(prompt ?? title), axis: axis)
        }
    }

    private func commit() {
        pending?.cancel()
        PendingTyping.done(id)
        guard started, dirty else { return }
        dirty = false
        if text != typed { text = typed }
    }
}

/// The description box: several lines, typed at a pause (TypedField).
struct DebouncedTextField: View {
    let title: String
    @Binding var text: String
    var prompt = ""
    var lines: ClosedRange<Int> = 1...1

    var body: some View {
        TypedField(title, text: $text, prompt: prompt, axis: .vertical, lines: lines)
    }
}
