import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

enum EntryStep: Int, CaseIterable, Identifiable {
    case customer, pieces, payment, review
    var id: Int { rawValue }
    var title: String { ["Customer", "Pieces", "Payment", "Review"][rawValue] }
    var next: EntryStep { EntryStep(rawValue: min(rawValue + 1, 3)) ?? .review }
    var previous: EntryStep { EntryStep(rawValue: max(rawValue - 1, 0)) ?? .customer }
}

/// Where a step stands, shown on its tab: a tick when it is complete, an amber dot when it needs a look.
enum EntryStepState {
    case done, attention
}

struct EntrySteps: View, Equatable {
    @Binding var selection: EntryStep
    /// Optional per-step state; a step with none shows its name alone.
    var states: [EntryStep: EntryStepState] = [:]
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Redrawn only when the step or a step's state changes, not on every key of the form under it (`.equatable()`).
    static func == (a: EntrySteps, b: EntrySteps) -> Bool {
        a.selection == b.selection && a.states == b.states
    }

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: pt(4)), count: typeSize.isAccessibilitySize ? 2 : 4), spacing: pt(4)) {
            ForEach(EntryStep.allCases) { step in
                Button {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    selection = step
                } label: {
                    HStack(spacing: pt(4)) {
                        if states[step] == .done {
                            Image(systemName: "checkmark").imageScale(.small).fontWeight(.bold)
                        }
                        Text(step.title)
                        if states[step] == .attention {
                            Image(systemName: "exclamationmark.circle.fill").imageScale(.small).foregroundStyle(Tone.owed.ink)
                        }
                    }
                        .font(.house(.subheadline).weight(selection == step ? .semibold : .regular))
                        .foregroundStyle(selection == step ? Theme.accent : Color.secondary)
                        .frame(maxWidth: .infinity, minHeight: Metrics.tap)
                        .background(selection == step ? Theme.accent.opacity(0.1) : Color.clear, in: .rect(cornerRadius: Radius.tile, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Step \(step.rawValue + 1) of 4: \(step.title)" + (states[step] == .done ? ", done" : states[step] == .attention ? ", needs a look" : ""))
                .accessibilityAddTraits(selection == step ? .isSelected : [])
            }
        }
        .padding(.horizontal, pt(16)).padding(.vertical, pt(8))
        .background(Theme.ground)
        // A light tick as the step changes, from the tabs or from Continue.
        .sensoryFeedback(.selection, trigger: selection)
    }
}

struct EntryContinue: View {
    @Binding var selection: EntryStep

    var body: some View {
        HStack(spacing: pt(12)) {
            if selection != .customer {
                Button("Back", systemImage: "chevron.left") { move(selection.previous) }
                    .buttonStyle(.houseGlass).largeOnPhone()
            }
            // The width goes on the label: on the button itself the glass kept its own size and the step's main
            // action sat as a small pill in the middle of the bar.
            Button { move(selection.next) } label: {
                Label("Continue", systemImage: "arrow.right").frame(maxWidth: .infinity)
            }
                .buttonStyle(.houseProminent).largeOnPhone()
                .accessibilityHint("Continue to \(selection.next.title)")
        }
        .padding(pt(16))
    }

    private func move(_ step: EntryStep) {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        selection = step
    }
}

/// The available window width decides the layout, including iPad Split View and resized windows.
struct TransactionWorkspace<Editor: View, Review: View, Footer: View>: View {
    @ViewBuilder let editor: () -> Editor
    @ViewBuilder let review: () -> Review
    @ViewBuilder let footer: () -> Footer
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The window's width, read once per change of width. A `GeometryReader` here re-ran the whole form on every frame
    /// of the keyboard's slide (the keyboard shrinks the safe area, so its height changes each frame); width alone
    /// does not move with it. Zero until the first layout, which draws nothing for that one pass.
    @State private var width: CGFloat = 0

    var body: some View {
        let wide = width >= 820 && !typeSize.isAccessibilitySize
        // One place for the editor whatever the width: the summary column comes and goes beside it. Choosing between two
        // layouts (and drawing nothing on the first pass) made a new form whenever the width crossed the line or the page
        // first appeared, so the box being typed in lost the keyboard and the form jumped to its top (an iPad turned, a
        // window resized; owner, 2026-12-03: "glitching and not responding during form editing").
        HStack(spacing: 0) {
            editor().scrollContentBackground(.hidden).background(Theme.ground)
                .frame(maxWidth: .infinity)
                .safeAreaBar(edge: .bottom, spacing: 0) {
                    if !wide { footer() }
                }
            if wide {
                Divider()
                VStack(spacing: 0) {
                    ScrollView { review().padding(pt(20)) }
                    footer()
                }
                .frame(width: min(380, width * 0.35))
                .background(Theme.ground)
            }
        }
        // Until the width is known, nothing shows (the form is laid out once, not narrow and then wide).
        .opacity(width == 0 ? 0 : 1)
        .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { now in
            if now != width { width = now }
        }
    }
}

/// Holds a screen's content as it was while something else is on top of it (a piece being typed in is pushed over the
/// form, and every key it types changes the draft the form beneath is built from). While `frozen` on both sides of a
/// change, the content is not asked again; the moment it is off, it is drawn from the draft as it now is.
struct FrozenWhile<Content: View>: View, Equatable {
    let frozen: Bool
    @ViewBuilder let content: () -> Content

    static func == (a: FrozenWhile<Content>, b: FrozenWhile<Content>) -> Bool { a.frozen && b.frozen }

    var body: some View { content() }
}

struct TransactionReviewRow: Identifiable {
    let label: String
    let value: String
    var id: String { label }
}

/// The same contextual summary accompanies piece editing on a wide window.
struct PieceInspector: View {
    let title: String
    let rows: [TransactionReviewRow]

    var body: some View {
        VStack(alignment: .leading, spacing: pt(20)) {
            Label("Piece summary", systemImage: "sparkles")
                .font(.house(.subheadline).weight(.semibold)).foregroundStyle(Theme.accent)
            Text(title.isEmpty ? "New piece" : title).font(.house(.headline))
            Divider()
            ForEach(rows) { row in
                LabeledContent(row.label, value: row.value.isEmpty ? "—" : row.value)
                    .font(.house(.subheadline)).monospacedDigit()
            }
        }
        .padding(pt(20))
        .houseCard()
    }
}

struct TransactionReview: View {
    let customer: String
    var contact: String = ""
    let pieces: [TransactionReviewRow]
    let figures: [TransactionReviewRow]

    var body: some View {
        VStack(alignment: .leading, spacing: pt(20)) {
            Label("At a glance", systemImage: "list.clipboard")
                .font(.house(.subheadline).weight(.semibold)).foregroundStyle(Theme.accent)
            VStack(alignment: .leading, spacing: pt(4)) {
                Text(customer.isEmpty ? "Walk-in" : customer).font(.house(.headline))
                if !contact.isEmpty { Text(contact).font(.house(.subheadline)).foregroundStyle(.secondary) }
            }
            Divider()
            VStack(alignment: .leading, spacing: pt(12)) {
                Text("\(pieces.count) piece\(pieces.count == 1 ? "" : "s")").font(.house(.caption).weight(.semibold)).foregroundStyle(.secondary)
                if pieces.isEmpty {
                    Text("Add a piece to begin.").font(.house(.subheadline)).foregroundStyle(.secondary)
                }
                ForEach(pieces) { row in reviewRow(row) }
            }
            Divider()
            VStack(spacing: pt(12)) {
                ForEach(figures) { row in reviewRow(row) }
            }
        }
        .padding(pt(20))
        .houseCard()
    }

    private func reviewRow(_ row: TransactionReviewRow) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: pt(12)) {
            Text(row.label).font(.house(.subheadline)).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Text(row.value).font(.house(.subheadline).weight(.medium)).monospacedDigit()
                .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
        }
    }
}
