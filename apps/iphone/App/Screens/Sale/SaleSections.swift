import SwiftUI
import ERPCore

// The sections of New sale, in the order of the web's page (sale-page.tsx): the customer, the
// pieces, the rates, the discount, what is handed over in exchange, what is paid now, the shop's own
// fields, the delivery, and the totals.

@MainActor
extension SaleForm {
    // MARK: 1. Customer

    func customerNote(_ f: SaleFigures) -> String {
        if draft.customerId != nil { return "\(f.who.name) is on file: the sale goes on their account." }
        if f.who.id != nil { return "That number is on file as \(f.who.name): the sale goes to them." }
        if f.namedCustomer { return "\(f.who.name) is new: the ERP adds them to the book when the sale is saved." }
        return "Walk-in. No customer is made; overpayment can't be kept as credit."
    }

    @ViewBuilder
    func customerSection(_ f: SaleFigures) -> some View {
        Section {
            // The book is offered as the name is typed, as on the web (customer-autocomplete.tsx); a number typed
            // first finds its customer too. Typing again lets go of a pick.
            CustomerField(
                name: draft.customerName,
                pickedId: draft.customerId,
                phone: $draft.customerPhone,
                book: book.customers.items,
                recent: { CustomerField.recent(invoices: book.invoices.items, orders: book.orders.items, book: book.customers.items) },
                type: { draft.typeName($0) },
                pick: { pickCustomer($0) }
            )
            // Their store credit (decision "Store credit"): Use it holds the rate and takes it off the bill.
            StoreCreditNotice(customerId: draft.customerId, onUse: { useStoreCredit($0) }, usedIds: creditsOnBill)
        } header: {
            LedgerHeading(title: "Customer")
        } footer: {
            Text(customerNote(f))
        }
    }

    /// The credits this sale already carries as an exchange line.
    var creditsOnBill: Set<String> {
        Set(StoreCredits.open(for: draft.customerId, book: book)
            .filter { s in draft.exchanges.contains { spendsCredit($0.description, s.credit.fromInvoiceId) } }
            .map(\.credit.id))
    }

    /// A customer's store credit onto this sale (web sale-page.tsx applyStoreCredit): the rate they were promised into its
    /// box, held so it is never written back as the shop's rate (SaleScanHeld), and what is left of the credit as the
    /// bill's exchange line, `Store credit · INV-…` (not a payment: that money came in the day it was paid).
    func useStoreCredit(_ s: CreditState) {
        PendingTyping.flush()
        var held: [String: String] = [:]
        for h in heldRateEntries(s.credit.rates) {
            let text = String(format: "%.2f", h.rate)
            draft.rates[h.box.rawValue] = text
            held[h.box.rawValue] = text
        }
        if !held.isEmpty { SaleScanHeld.hold(held, before: draft) }
        if !draft.exchanges.contains(where: { spendsCredit($0.description, s.credit.fromInvoiceId) }) {
            var rows = draft.exchanges.filter { !$0.isBlank }
            var row = SaleExchangeRow.blank()
            row.description = creditLineDescription(s.credit.fromInvoiceId)
            row.value = PaymentText.field(s.left)
            row.valueTyped = true
            rows.append(row)
            draft.exchanges = rows
        }
        ratesNote = StoreCredits.usedNote(s, bill: "sale")
    }

    // MARK: 2. Pieces

    func spec(_ line: SaleLine) -> String {
        var parts: [String] = [describeMetal(line.metalType, line.karat)]
        if line.metalWeightG > 0 { parts.append(SaleNumber.grams(line.metalWeightG) + "g") }
        if let size = line.size, !size.isEmpty { parts.append("Size \(size)") }
        // A key made up for one bill is not a stock number (lib/sku.ts stockSku).
        if let stock = line.stockSku { parts.append(stock) }
        return parts.joined(separator: " · ")
    }

    func lineRow(_ line: SaleLine, _ f: SaleFigures) -> some View {
        // A piece gone from the shelf since it went on the sale (sold at the counter, or on another phone).
        let gone = book.products.loaded && !line.isOneOff && book.products.item(line.sku) == nil
        return VStack(alignment: .leading, spacing: pt(4)) {
            TwoLine(title: line.name.isEmpty ? (line.stockSku ?? "New piece") : line.name, subtitle: spec(line), trailing: Money.pkr(f.price(of: line.sku)))
            if line.isCustomPrice {
                Text("Fixed price: \(Money.pkr(line.customPrice ?? 0))").font(.house(.caption)).foregroundStyle(Tone.owed.ink)
            }
            if line.metalType == "silver", !line.isCustomPrice, let rate = line.silverRatePerGram, rate > 0 {
                Text("Rate: \(SaleNumber.grams(rate))/g").font(.house(.caption)).foregroundStyle(.secondary)
            }
            if gone {
                Label("No longer in stock", systemImage: "exclamationmark.triangle.fill").font(.house(.caption)).foregroundStyle(Tone.problem.ink)
            }
        }
        .contentShape(.rect)
    }

    func lineButton(_ line: SaleLine, _ f: SaleFigures) -> some View {
        Button { editing = line } label: { lineRow(line, f) }
            .buttonStyle(.plain)
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                Button(role: .destructive) { remove(line.sku) } label: { Label("Remove", systemImage: "trash") }
            }
            .contextMenu {
                Button(role: .destructive) { remove(line.sku) } label: { Label("Remove", systemImage: "trash") }
            }
    }

    func resultRow(_ p: Product, _ f: SaleFigures) -> some View {
        let price = calculateProductCosts(PricedPiece(p), f.rateBook.pricing).totalPrice
        return Button { add(p) } label: {
            TwoLine(title: p.name, subtitle: p.sku, trailing: Money.pkr(price)).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    func piecesSection(_ f: SaleFigures) -> some View {
        let taken = Set(draft.lines.map { $0.sku })
        let results = SaleLookup.matches(query, in: book.products.items, excluding: taken)
        Section {
            ForEach(draft.lines) { line in lineButton(line, f) }
            HStack(spacing: pt(8)) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search stock by SKU or name", text: $query)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .onSubmit { addTyped() }
            }
            ForEach(results) { p in resultRow(p, f) }
            if let notice {
                Label(notice, systemImage: "exclamationmark.circle").font(.house(.footnote)).foregroundStyle(Tone.problem.ink)
            }
            Button { scanning = true } label: { Label("Scan a tag", systemImage: "qrcode.viewfinder") }
            // Straight to the piece: no "this bill only or stock too?" question first (owner, 2026-10-24). Stock is made on Stock.
            Button { startNewItem() } label: { Label("New item", systemImage: "plus.circle") }
        } header: {
            LedgerHeading(title: "Pieces")
        }
    }

    // MARK: 3. Rates

    func rateBinding(_ key: RateInputKey) -> Binding<String> {
        Binding(
            get: { SaleRateBook(settings: book.settings.value, typed: draft.rates).text(key) },
            set: { draft.rates[key.rawValue] = $0 }
        )
    }

    var staleRateText: String {
        let s: Settings? = book.settings.value
        let main: Double = s?[keyPath: RateKeys.main.value] ?? 0
        return "The rate was not set today (\(RateKeys.main.label) \(Money.grouped(main)) · \(RateKeys.whenSet(s?.ratesUpdatedAt))). Tap to set it, or carry on."
    }

    @ViewBuilder
    func ratesSection(_ f: SaleFigures) -> some View {
        // The shop's rate not set today: say so, never block the sale (RateStaleNotice).
        let stale = f.hasPieces && !RateKeys.setToday(book.settings.value)
        if !f.boxes.isEmpty || stale {
            Section {
                if stale {
                    Button { rateSheet = true } label: {
                        Label(staleRateText, systemImage: "exclamationmark.triangle.fill")
                            .font(.house(.footnote))
                            .foregroundStyle(Tone.owed.ink)
                    }
                }
                ForEach(f.boxes) { box in
                    LabeledContent(box.label) {
                        TypedField("0", text: rateBinding(box.key))
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                    }
                }
                if !draft.rates.isEmpty {
                    Button("Back to today's rates") { draft.rates = [:] }
                }
            } header: {
                LedgerHeading(title: "Rates (PKR per gram)")
            } footer: {
                Text("Used for this sale only. A rate typed here is not saved as today's rate: set that from the rate chip.")
            }
        }
    }

    // MARK: 4. Discount

    @ViewBuilder
    func discountSection(_ f: SaleFigures) -> some View {
        Section {
            SaleNumberField(label: "Amount (PKR)", text: $draft.discount, rupees: true)
            // sale-page.tsx: offered once the bill can be worked out; the bill before any discount is the pieces less the exchange.
            if f.hasEstimate {
                RoundOffChips(payable: f.subtotal - f.exchange, discount: f.discount) { n in
                    draft.discount = n > 0 ? String(Int(n)) : ""
                }
            }
        } header: {
            LedgerHeading(title: "Discount")
        } footer: {
            if let problem = f.discountProblem { Text(problem).foregroundStyle(Tone.problem.ink) }
        }
    }

    // MARK: 5. Exchange

    private enum ExchangeField { case description, karat, weightG, ratePerGram, value }

    private func exchangePatch(_ field: ExchangeField, _ text: String) -> ExchangeRowPatch {
        switch field {
        case .description: return ExchangeRowPatch(description: text)
        case .karat: return ExchangeRowPatch(karat: text)
        case .weightG: return ExchangeRowPatch(weightG: text)
        case .ratePerGram: return ExchangeRowPatch(ratePerGram: text)
        case .value: return ExchangeRowPatch(value: text)
        }
    }

    private func exchangeText(_ row: SaleExchangeRow, _ field: ExchangeField) -> String {
        switch field {
        case .description: return row.description
        case .karat: return row.karat
        case .weightG: return row.weightG
        case .ratePerGram: return row.ratePerGram
        case .value: return row.value
        }
    }

    /// One box of a payment row, found by the row's id (not its place in the list): a box handing over its last keys
    /// as its row is taken off writes to nothing rather than to a row that is gone (TypedField).
    private func paymentBinding(_ id: String, _ field: WritableKeyPath<SalePaymentRow, String>) -> Binding<String> {
        Binding(
            get: { draft.payments.first(where: { $0.id == id })?[keyPath: field] ?? "" },
            set: { text in
                if let i = draft.payments.firstIndex(where: { $0.id == id }) { draft.payments[i][keyPath: field] = text }
            }
        )
    }

    /// A row's field, edited through ERPCore's `applyExchangeRowChange`: grams × rate refills the
    /// amount until someone types one.
    private func exchangeBinding(_ id: String, _ field: ExchangeField) -> Binding<String> {
        Binding(
            get: {
                guard let row = draft.exchanges.first(where: { $0.id == id }) else { return "" }
                return exchangeText(row, field)
            },
            set: { text in draft.changeExchange(id, exchangePatch(field, text)) }
        )
    }

    private func exchangeRow(_ row: SaleExchangeRow) -> some View {
        let computed = !row.valueTyped && SaleNumber.value(row.weightG) > 0 && SaleNumber.value(row.ratePerGram) > 0
        return VStack(alignment: .leading, spacing: pt(8)) {
            HStack(spacing: pt(10)) {
                TypedField("What it is (e.g. old ring)", text: exchangeBinding(row.id, .description))
                TypedField("Amount", text: exchangeBinding(row.id, .value), clean: PaymentText.whole)
                    .keyboardType(.numberPad)
                    .multilineTextAlignment(.trailing)
                    .monospacedDigit()
                    .frame(width: 110)
            }
            if row.hasDetails || openedExchange.contains(row.id) {
                HStack(spacing: pt(10)) {
                    // Karat only where the house sells gold; a silver house weighs without it.
                    if House.metal == "gold" {
                        Picker("Karat", selection: exchangeBinding(row.id, .karat)) {
                            Text("Karat").tag("")
                            ForEach(["24k", "22k", "21k", "18k"], id: \.self) { k in Text(k).tag(k) }
                        }
                        .pickerStyle(.menu)
                        .labelsHidden()
                    }
                    TypedField("Grams", text: exchangeBinding(row.id, .weightG))
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                    TypedField("Rate / g", text: exchangeBinding(row.id, .ratePerGram))
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                }
                if computed {
                    Text("Amount = grams × rate. Type an amount to change it.")
                        .font(.house(.caption))
                        .foregroundStyle(.secondary)
                }
            } else {
                Button("+ Weight & rate") { openedExchange.insert(row.id) }
                    .font(.house(.caption))
                    .buttonStyle(.borderless)
            }
            Button(role: .destructive) { draft.removeExchange(row.id) } label: { Label("Remove", systemImage: "trash") }
                .font(.house(.caption))
                .buttonStyle(.borderless)
        }
    }

    @ViewBuilder
    func exchangeSection() -> some View {
        let total = exchangeRowsTotal(draft.exchanges.map { $0.core })
        Section {
            ForEach(draft.exchanges) { row in
                exchangeRow(row)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button(role: .destructive) { draft.removeExchange(row.id) } label: { Label("Remove", systemImage: "trash") }
                    }
            }
            Button { draft.addExchange() } label: {
                Label("Add another exchange", systemImage: "plus")
            }
            if draft.exchanges.count > 1 && total > 0 {
                MoneyRow("Exchange total", total)
            }
        } header: {
            LedgerHeading(title: "Exchange / trade-in")
        }
    }

    // MARK: 6. Payments taken now

    private func referencePrompt(_ method: String) -> String {
        switch method {
        case "Cheque": return "Cheque no."
        case "Card": return "Last 4 digits"
        case "Bank Transfer": return "Reference"
        default: return "No reference"
        }
    }

    private func paymentRow(_ row: Binding<SalePaymentRow>, _ f: SaleFigures) -> some View {
        let single = draft.payments.count < 2
        return VStack(alignment: .leading, spacing: pt(8)) {
            HStack(spacing: pt(10)) {
                TypedField("Amount (PKR)", text: paymentBinding(row.wrappedValue.id, \.amount), clean: PaymentText.whole)
                    .keyboardType(.numberPad)
                    .monospacedDigit()
                Button(single ? "Paid in full" : "The rest") { draft.payRest(row.wrappedValue.id, total: f.total) }
                    .buttonStyle(.bordered)
                    .moneyTapSize()
                    .disabled(!f.hasEstimate)
            }
            HStack(spacing: pt(10)) {
                Picker("Paid by", selection: row.method) {
                    ForEach(PaymentMethods.all, id: \.self) { m in Text(m).tag(m) }
                }
                .pickerStyle(.menu)
                TypedField(referencePrompt(row.wrappedValue.method), text: paymentBinding(row.wrappedValue.id, \.reference))
                    .multilineTextAlignment(.trailing)
                    .disabled(row.wrappedValue.method == "Cash")
            }
            Button(role: .destructive) { draft.removePayment(row.wrappedValue.id) } label: { Label("Remove", systemImage: "trash") }
                .font(.house(.caption))
                .buttonStyle(.borderless)
        }
    }

    @ViewBuilder
    func paymentSection(_ f: SaleFigures) -> some View {
        Section {
            ForEach($draft.payments) { $row in
                paymentRow($row, f)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button(role: .destructive) { draft.removePayment(row.id) } label: { Label("Remove", systemImage: "trash") }
                    }
            }
            Button { draft.addPayment() } label: {
                Label("Add another payment", systemImage: "plus")
            }
            if f.hasEstimate { balanceRow(f) }
        } header: {
            LedgerHeading(title: "Payment received")
        } footer: {
            Text("Taken as the invoice is written and filed in its payment history. Leave it empty if nothing is paid yet: a payment can still be recorded after.")
        }
    }

    /// What is left after the payments, in the ERP's words (InvoiceCredit): due, paid in full, or the
    /// customer's credit. A walk-in's extra is change, not credit, and the server refuses it.
    @ViewBuilder
    func balanceRow(_ f: SaleFigures) -> some View {
        let line = balanceLine(f.balance)
        if f.overpaid {
            MoneyRow("More than the total by", abs(f.balance), tone: .problem)
        } else if line.state == .credit {
            MoneyRow(line.label, line.amount, tone: .credit)
        } else if line.state == .paid {
            LabeledContent(line.label) {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(Tone.settled.ink)
            }
        } else {
            MoneyRow(line.label, line.amount, tone: .owed)
        }
    }

    // MARK: 7. For the shop: taken by, rates off the bill, a note, the margin

    /// The house's counter names (STORE_TAKEN_BY), counted and filtered on: "Ammar" typed three ways is three
    /// people to a filter. Free text only when the house has no list.
    @ViewBuilder
    var takenByRow: some View {
        let names = session.shop.takenBy
        if names.isEmpty {
            LabeledContent("Taken by") {
                TypedField("Not set", text: $draft.takenBy)
                    .multilineTextAlignment(.trailing)
                    .personName()
            }
        } else {
            Picker("Taken by", selection: $draft.takenBy) {
                Text("Not set").tag("")
                ForEach(names, id: \.self) { n in Text(n).tag(n) }
                // A name kept in a saved sale that the list has dropped since stays selectable.
                if !draft.takenBy.isEmpty && !names.contains(draft.takenBy) { Text(draft.takenBy).tag(draft.takenBy) }
            }
        }
    }

    /// "PKR 4,500 a gram · our cost…": the 24k rate worked into what a gram of jewellery costs the shop.
    @ViewBuilder
    func costRateRows(_ f: SaleFigures) -> some View {
        let ratti = House.margin.rattiLess ?? 0
        let perGram = SaleNumber.value(draft.costTola) / SALE_GRAMS_PER_TOLA
        let sheetTola = ((book.settings.value?.goldRatePerGram24k ?? 0) * SALE_GRAMS_PER_TOLA).rounded()
        LabeledContent("24k rate now (PKR / tola)") {
            TypedField("For our margin", text: $draft.costTola)
                .keyboardType(.numberPad)
                .multilineTextAlignment(.trailing)
                .monospacedDigit()
        }
        if perGram > 0 {
            Text("\(Money.pkr(perGram)) a gram · our cost \(Money.pkr(goldCostPerGram(perGram, rattiLess: ratti))) a gram of jewellery (24k less \(SaleNumber.grams(ratti)) ratti).")
                .font(.house(.caption))
                .foregroundStyle(.secondary)
        } else {
            Text("Without it the margin is taken as \(Int((House.margin.assumedMargin * 100).rounded()))%.")
                .font(.house(.caption))
                .foregroundStyle(.secondary)
        }
        if sheetTola > 0 && sheetTola != SaleNumber.value(draft.costTola).rounded() {
            Button("Use the rate sheet's \(Money.grouped(sheetTola)) a tola") { draft.costTola = String(Int(sheetTola)) }
                .font(.house(.caption))
                .buttonStyle(.borderless)
        }
        if let m = f.margin { marginRow(m) }
    }

    func marginWords(_ m: Margin) -> String {
        if m.assumed { return "≈ \(percentLabel(m)) (no 24k rate given — assumed)" }
        var s = "\(percentLabel(m)) · \(Money.pkr(m.profit))"
        if m.costedShare < 0.999 {
            let rest = Int(((1 - m.costedShare) * 100).rounded())
            s += " · \(rest)% of it at \(Int((House.margin.assumedMargin * 100).rounded()))% (no weight)"
        }
        return s
    }

    /// What the shop earns on this sale, blurred until tapped: the counter turns its screen to show a
    /// customer the bill, and a margin beside the total is the one thing they must not read off it.
    func marginRow(_ m: Margin) -> some View {
        let tone: Color = m.assumed ? Tone.quiet.ink : (m.percent < 0 ? Tone.late.ink : Tone.settled.ink)
        return Button { marginShown.toggle() } label: {
            HStack(spacing: pt(12)) {
                Label("We earn", systemImage: "lock").foregroundStyle(.secondary)
                Spacer()
                Text(marginShown ? marginWords(m) : "00.0% · PKR 00,000")
                    .monospacedDigit()
                    .foregroundStyle(tone)
                    .multilineTextAlignment(.trailing)
                    .blur(radius: marginShown ? 0 : 6)
                    .privacySensitive()
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(marginShown ? "Hide our margin" : "Show our margin")
    }

    @ViewBuilder
    func shopSection(_ f: SaleFigures) -> some View {
        Section {
            takenByRow
            Toggle(isOn: $draft.hideRates) {
                VStack(alignment: .leading, spacing: pt(2)) {
                    Text("Leave rates off the printed bill")
                    Text("Prices stay the same. The invoice just won't show the per-gram rate.")
                        .font(.house(.caption))
                        .foregroundStyle(.secondary)
                }
            }
            TypedField("Internal note", text: $draft.internalNote,
                      prompt: "Changes still to make, promises given, anything to remember about this sale", axis: .vertical)
                .lineLimit(2...6)
            // Houses that cost a sale by its gold ask for the 24k rate now (lib/margin.ts); Mina's silver does not.
            if House.margin.rattiLess != nil { costRateRows(f) }
        } header: {
            LedgerHeading(title: "For the shop")
        } footer: {
            Text("Never printed on the bill or sent to the customer.")
        }
    }

    // MARK: 7b. Delivery

    var expectedDateBinding: Binding<Date> {
        Binding(
            get: { SaleDates.date(draft.delivery.expectedDate) ?? Date() },
            set: { draft.delivery.expectedDate = SaleDates.string($0) }
        )
    }

    var hasExpectedDate: Binding<Bool> {
        Binding(
            get: { !draft.delivery.expectedDate.isEmpty },
            set: { on in draft.delivery.expectedDate = on ? SaleDates.string(Date()) : "" }
        )
    }

    @ViewBuilder
    func deliverySection(_ f: SaleFigures) -> some View {
        Section {
            Toggle("Deliver this", isOn: $draft.delivery.required)
            if draft.delivery.required {
                let known = SaleLookup.knownAddresses(
                    customerId: f.who.id,
                    customerAddress: book.customers.item(f.who.id ?? "")?.address,
                    invoices: book.invoices.items
                )
                if !known.isEmpty {
                    Menu("Address on file") {
                        ForEach(known, id: \.self) { a in Button(a) { draft.delivery.address = a } }
                    }
                }
                TypedField("Delivery address", text: $draft.delivery.address, prompt: "House / flat, street, area", axis: .vertical)
                    .lineLimit(2...4)
                TypedField("City", text: $draft.delivery.city, prompt: "Karachi")
                Toggle("Expected date", isOn: hasExpectedDate)
                if !draft.delivery.expectedDate.isEmpty {
                    DatePicker("Date", selection: expectedDateBinding, displayedComponents: .date)
                }
                TypedField("Receiver name", text: $draft.delivery.contactName, prompt: "If not the customer")
                    .personName()
                TypedField("Receiver phone", text: $draft.delivery.contactPhone, prompt: "Optional")
                    .fieldKind(.telephoneNumber)
                    .keyboardType(.phonePad)
                    .contactPickable { pick in
                        if !pick.phone.isEmpty { draft.delivery.contactPhone = pick.phone }
                        if let n = pick.nameToFill(over: draft.delivery.contactName) { draft.delivery.contactName = n }
                    }
                SaleNumberField(label: "Delivery charge (PKR)", text: $draft.delivery.charge, prompt: "0 if free", rupees: true)
                TypedField("Instructions", text: $draft.delivery.notes, prompt: "Landmark, timing, gate code")
            }
        } header: {
            LedgerHeading(title: "Delivery")
        }
    }

    // MARK: The summary under the steps

    /// Where each step stands, from the sale as typed: a tick when it is complete, an amber dot where Save is
    /// held up (Payment carries the bill's `moneyBlockedReason`, Review a missing Taken by; the bar at the foot says it in words).
    func stepStates(_ f: SaleFigures) -> [EntryStep: EntryStepState] {
        var out: [EntryStep: EntryStepState] = [:]
        if f.namedCustomer { out[.customer] = .done }
        if f.hasPieces { out[.pieces] = f.missingRates.isEmpty ? .done : .attention }
        if f.moneyBlockedReason != nil {
            // An empty sale is not yet a problem to look at: the Pieces step has nothing, and says so.
            if f.hasPieces { out[.payment] = .attention }
        } else if f.hasEstimate && f.paidNow > 0 {
            out[.payment] = .done
        }
        // Taken by sits on Review: the dot says where the missing name is chosen.
        if f.hasPieces && f.takenByMissing { out[.review] = .attention }
        return out
    }

    /// The sale's total and what it still asks, pinned under the steps on Pieces and Payment so the figure is
    /// in view as pieces are added and money is taken.
    func saleSummary(_ f: SaleFigures) -> some View {
        let line = balanceLine(f.balance)
        let total = Text(f.hasEstimate ? "Total \(Money.pkr(f.total))" : "Total …")
            .font(.house(.title3).weight(.semibold))
            .monospacedDigit()
            .contentTransition(.numericText(value: f.total))
        let due: Text = {
            guard f.hasEstimate else { return Text("") }
            if f.overpaid { return Text("Over \(Money.pkr(abs(f.balance)))").foregroundStyle(Tone.problem.ink) }
            switch line.state {
            case .due: return Text("Due \(Money.pkr(line.amount))").foregroundStyle(Tone.owed.ink)
            case .credit: return Text("In credit \(Money.pkr(line.amount))").foregroundStyle(Tone.credit.ink)
            // Paid is what a sale is meant to be: said quietly (CONVENTIONS rule 15).
            case .paid: return Text("Paid in full").foregroundStyle(.secondary)
            }
        }()
        return ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: pt(12)) {
                total.lineLimit(1)
                Spacer(minLength: 8)
                summaryDue(due, f)
            }
            VStack(alignment: .leading, spacing: pt(2)) {
                total
                summaryDue(due, f)
            }
        }
        .padding(.horizontal, pt(16)).padding(.vertical, pt(8))
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.ground)
        .accessibilityElement(children: .combine)
        .motion(f.balance)
    }

    private func summaryDue(_ due: Text, _ f: SaleFigures) -> some View {
        due.font(.house(.subheadline).weight(.semibold))
            .monospacedDigit()
            .contentTransition(.numericText(value: f.balance))
            .lineLimit(1)
    }

    // MARK: 8. Totals

    @ViewBuilder
    private func totalRow(_ label: String, _ value: Double, _ f: SaleFigures, signed: Bool = false, strong: Bool = false) -> some View {
        if f.hasEstimate {
            MoneyRow(label, signed ? -value : value, emphasis: strong, signed: signed)
        } else {
            LabeledContent(label) { Text("Pending rates").foregroundStyle(.secondary) }
        }
    }

    @ViewBuilder
    func totalsSection(_ f: SaleFigures) -> some View {
        Section {
            totalRow("Subtotal", f.subtotal, f)
            if f.discount != 0 { totalRow("Discount", f.discount, f, signed: true) }
            if f.exchange != 0 { totalRow("Exchange", f.exchange, f, signed: true) }
            totalRow("Total", f.total, f, strong: true)
            if f.hasEstimate {
                if f.paidNow > 0 { totalRow("Paid now", f.paidNow, f) }
                balanceRow(f)
            }
        } header: {
            LedgerHeading(title: "Totals")
        }
    }

    /// The same pieces can go to the workshop as an order instead (sale-page.tsx "Create order",
    /// /orders/add?fromCart=1): the order form opens on them, and the sale is cleared when the order saves.
    @ViewBuilder
    func orderSection() -> some View {
        // A sale already billed is not turned into an order.
        if edit == nil {
            Section {
                Button {
                    // An order half typed is kept in Drafts, so nothing is thrown away; with drafts off it is asked about.
                    if NewOrderDraftStore.orderInProgress && !draftsKept { confirmingOrder = true } else { createOrder() }
                } label: {
                    Label("Create order", systemImage: "list.clipboard")
                }
                .disabled(draft.lines.isEmpty)
            } footer: {
                Text("Invoice bills it now. Order sends it to the workshop first, with an advance if taken.")
            }
        }
    }

    /// Whether an unfinished form is kept in Drafts (not turned off, not the demo).
    var draftsKept: Bool { (book.settings.value?.autoDraftForms ?? true) && !House.isDemo }

    func createOrder() {
        PendingTyping.flush()
        // The order in progress goes to Drafts under its own id (durably); the order made from these pieces is a new draft.
        if let held = NewOrderDraftStore.load(business: biz.id), draftsKept {
            let settings = book.settings.value
            WorkDraftSync.order.release(business: biz, enabled: true) { WorkDraftSync.snapshot(held, settings: settings) }
        }
        NewOrderDraftStore.startFromSale(draft)
        openOrder = Route(path: "/orders/add?resume=1")
    }

    /// A rate typed on the sale becomes the shop's, after the invoice is saved and never before (the invoice
    /// is priced from the rates in hand), as the web does. It is not waited for: if it does not go, the
    /// sale is still saved and a line says so.
    func keepRates(_ rates: [String: Double], business: Business) async {
        Outbox.shared.send(op: "setRates", fields: ["rates": rates], business: business, label: "Rates")
    }

    // MARK: Save

    /// The one action of the screen, with the ERP's own words above it: what it refused, else why
    /// Save is off (sale-page.tsx `invoiceBlockedReason`: a disabled button with no explanation reads as broken).
    func saveBar(_ f: SaleFigures) -> some View {
        VStack(spacing: pt(8)) {
            UpdateBanner()
            // What the refusal asks to be done about it. The refusal's own words come as an alert (failureAlert),
            // on whatever step the person is on.
            if alreadySold {
                // A new item is refused only once it is on an invoice: this sale was saved before
                // (a save sent again after the answer was lost), so there is nothing to take off.
                Text("This sale was already saved. Look for it in Invoices before saving it again.")
                    .font(.house(.footnote).weight(.semibold))
                    .multilineTextAlignment(.center)
                NavigationLink(value: Route(path: "/invoices")) {
                    Text("Open Invoices")
                }
                .buttonStyle(.bordered)
            }
            if !goneSkus.isEmpty {
                Button("Take them off the sale") {
                    draft.lines.removeAll { goneSkus.contains($0.sku) }
                    goneSkus = []
                    alreadySold = false
                }
                .buttonStyle(.bordered)
            }
            if !alreadySold && goneSkus.isEmpty, let reason = f.blockedReason {
                Text(reason)
                    .font(.house(.footnote))
                    .foregroundStyle(f.hasPieces ? Tone.problem.ink : Tone.quiet.ink)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
            }
            Button { Task { await save(f) } } label: {
                HStack(spacing: pt(8)) {
                    if saving { ProgressView().controlSize(.small) }
                    Text(edit != nil ? (f.hasEstimate ? "Save changes · \(Money.pkr(f.total))" : "Save changes")
                         : (f.hasEstimate ? "Save sale · \(Money.pkr(f.total))" : "Save sale"))
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.houseProminent)
            .largeOnPhone()
            .disabled(!f.canSave || saving || UpdateGate.blocked)
        }
        .padding(.horizontal, pt(16))
        .padding(.bottom, pt(8))
        .motion(alreadySold || !goneSkus.isEmpty)
    }

    /// The new invoice reaches the phone's shelf a moment after the server writes it; wait for it
    /// (a few seconds at most) so the invoice page opens on the invoice, not on "not found".
    func waitForInvoice(_ id: String) async {
        for _ in 0..<12 {
            if book.invoices.item(id) != nil { return }
            try? await Task.sleep(for: .milliseconds(250))
        }
    }

    func save(_ given: SaleFigures) async {
        // The last keys still held by a box (TypedField) are the sale's before it is priced and sent: with any handed
        // over, the figures are worked out again from the sale as it now stands.
        let f = PendingTyping.flush()
            ? SaleFigures(draft: draft, settings: book.settings.value, customers: book.customers.items, marginSettings: House.margin)
            : given
        guard f.canSave, !saving else { return }
        saving = true
        failure = nil
        goneSkus = []
        alreadySold = false
        if let edit {
            // The sale page's edit: the same write under the invoice's own number. Its rates are its own, held,
            // never the shop's (an edit writes no rate back).
            do {
                _ = try await ERPAPI.shared.write("createInvoice", draft.editPayload(f, invoiceId: edit.invoiceId) { book.products.item($0)?.qrCodeDataUrl }, business: biz)
                saving = false
                dismiss()
            } catch let e as ERPAPI.Failure {
                failure = e.message
                if e.status == 409 {
                    let refused = SaleLookup.refusal(in: e.message, lines: draft.lines)
                    goneSkus = refused.gone
                    alreadySold = refused.alreadySold
                }
            } catch {
                failure = error.localizedDescription
            }
            saving = false
            return
        }
        // Decided before the save, from the shop's rates as they stand now.
        // A rate a written bill set is the bill's, never today's (SaleScanHeld).
        let kept = SaleScanHeld.unheld(draft.ratesToWriteBack(f, current: book.settings.value), in: draft)
        do {
            // The request is built once: with no line it is kept on this phone under the request name made at this tap
            // (Outbox.queueForLater) and the pending row at the top of Invoices reads `pending`.
            let request = draft.payload(f) { book.products.item($0)?.qrCodeDataUrl }
            var pending = PendingSummary.make(op: "createInvoice", fields: request)
            pending.amount = f.total
            let out = try await ERPAPI.shared.write("createInvoice", request, business: biz, pending: pending)
            if let kept { let b = biz; Task { await keepRates(kept, business: b) } }
            SaleDraftStore.clear(business: biz.id)
            WorkDraftSync.sale.drop(business: biz)
            draft = SaleDraft()
            if ERPAPI.wasQueued(out) {
                // Saved on this phone, not yet at the ERP: the sale is done here. It shows as "Waiting to send" in Invoices
                // and goes by itself when the line is back.
                saving = false
                dismiss()
                return
            }
            let id = (out["invoice"] as? [String: Any])?["id"] as? String ?? ""
            if id.isEmpty {
                failure = "The sale was saved, but the ERP did not say its number. Look for it under Invoices."
            } else {
                await waitForInvoice(id)
                made = id
            }
        } catch let e as ERPAPI.Failure {
            // The ERP's own words, as they come: a piece sold meanwhile is a 409 that names it.
            failure = e.message
            if e.status == 409 {
                let refused = SaleLookup.refusal(in: e.message, lines: draft.lines)
                goneSkus = refused.gone
                alreadySold = refused.alreadySold
            }
        } catch {
            failure = error.localizedDescription
        }
        saving = false
    }
}
