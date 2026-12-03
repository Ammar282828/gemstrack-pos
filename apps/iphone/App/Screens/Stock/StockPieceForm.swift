import SwiftUI
import ERPCore

/// Add a piece to stock (/products/add) or edit one (/products/<sku>/edit): the ERP's product form
/// (src/components/product/product-form.tsx), every field it edits, in its order and under its checks,
/// saved through the ERP (`addProduct` / `updateProduct` on /api/app/write, lib/writes/products.ts): the
/// same SKU numbering, names and gold coin rules as the browser's store. Owners only, as Stock is.
///
/// The photo saves on its own, as the web's upload does (StockPiecePhotoField, /api/app/product-photo): the
/// form's Save never sends the photo, the tag's QR or the Shopify ids, so what is on file stays. A new piece
/// takes its photo once it is saved and has its SKU.
///
/// The web form puts the wastage back to 10% (25% with diamonds) whenever the metal, the diamonds, the
/// stones or the category changes, and also as it opens. Here an edit opens on the piece's own wastage, so
/// changing only its name never moves its price; every other reset is the web's, on opening and on change.
///
/// "/products/add?voice=1" (`fromVoice`) opens on what was said to the voice assistant (StockVoiceSeed), as the
/// web's add page opens on its handoff; the person checks it and presses Save, as there.
struct StockPieceForm: View {
    /// nil adds a piece.
    let sku: String?
    var onCreated: ((Product) -> Void)? = nil
    /// A new piece filled in from the voice assistant.
    var fromVoice = false

    @Environment(Book.self) private var book
    @Environment(Session.self) private var session

    var body: some View {
        content
            .task {
                book.products.need()
                book.settings.need()
            }
    }

    @ViewBuilder
    private var content: some View {
        if !session.isOwner {
            NotAvailableState("Only an owner can change the stock", why: "Ask an owner to add or edit the piece.")
                .navigationTitle(sku == nil ? "Add piece" : "Edit piece")
                .navigationBarTitleDisplayMode(.inline)
        } else if let sku {
            ShelfState(loaded: book.products.loaded, error: book.products.error, offline: book.products.offline, shape: .form) {
                if let p = book.products.item(sku) {
                    StockPieceEditor(original: p)
                } else {
                    notInStock(sku)
                }
            }
            .navigationTitle("Edit piece")
            .navigationBarTitleDisplayMode(.inline)
        } else {
            StockPieceEditor(original: nil, onCreated: onCreated, seed: fromVoice ? StockVoiceSeed.peek() : nil)
        }
    }

    /// A sold piece has left the stock, and the ERP's edit page cannot find it either; its own page says where it went.
    private func notInStock(_ sku: String) -> some View {
        ContentUnavailableView {
            Label("Not in stock", systemImage: "shippingbox")
        } description: {
            Text("\(sku) is not in stock, so it cannot be edited. A sold piece stays as it was sold.")
        } actions: {
            NavigationLink(value: Route(path: StockKit.piecePath(sku))) { Text("Open \(sku)") }
                .buttonStyle(.bordered)
        }
    }
}

// MARK: The form

private struct StockPieceEditor: View {
    /// The piece being edited, as it was when the form opened; nil adds one.
    let original: Product?
    let onCreated: ((Product) -> Void)?
    /// Opened on the voice assistant's piece: let go of it once shown, so it fills one form, as the web's is taken once.
    private let voiced: Bool

    @Environment(Book.self) private var book
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var f: StockPieceFields
    @State private var saving = false
    /// Names this new piece for the ERP's once-only check: a retry of the same piece reuses it, the next piece
    /// (even with the same figures) gets a fresh one rather than "already sent and recorded".
    @State private var batch = UUID().uuidString
    @State private var failure: String?
    @State private var saved: Saved?
    @State private var tick = 0
    #if os(macOS)
    /// Cancel was asked for while the form holds changes: asked once whether to let them go.
    @State private var confirmingCancel = false
    #endif

    private struct Saved: Equatable {
        let sku: String
        let name: String
    }

    init(original: Product?, onCreated: ((Product) -> Void)? = nil, seed: [String: Any]? = nil) {
        self.original = original
        self.onCreated = onCreated
        voiced = original == nil && seed != nil
        var start: StockPieceFields
        if let original {
            start = StockPieceFields(original)
            start.settle(keepWastage: true)
        } else {
            start = StockPieceFields()
            if let seed { start.fill(fromVoice: seed) }
            start.settle()
        }
        _f = State(initialValue: start)
    }

    private var editing: Bool { original != nil }

    var body: some View {
        Group {
            if let saved {
                savedPage(saved).transition(.opacity)
            } else {
                form.transition(.opacity)
            }
        }
        .motion(saved)
        .navigationTitle(saved != nil ? "Saved" : (editing ? "Edit piece" : "Add piece"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if saved != nil {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            #if os(macOS)
            if saved == nil {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { macCancel() }.disabled(saving)
                }
            }
            #endif
        }
        .failureAlert($failure, title: editing ? "The piece wasn't saved" : "The piece wasn't added")
        .savedFeedback(trigger: tick)
        .interactiveDismissDisabled(saving)
        .navigationBarBackButtonHidden(saving)
        .onAppear { if voiced { StockVoiceSeed.clear() } }
    }

    private var form: some View {
        #if os(macOS)
        macForm
        #else
        phoneForm
        #endif
    }

    @ViewBuilder
    private var phoneForm: some View {
        TransactionWorkspace {
        Form { Group {
            pieceSection
            if f.silver { finishSection }
            if f.isMensRing && !f.fixed { secondMetalSection }
            sizeSection
            priceSection
            if !f.fixed && !f.isGoldCoin { stonesSection }
            photoSection
            }
            .houseRows()
        }
        .formColumn()
        } review: {
            PieceInspector(title: f.name, rows: [
                .init(label: "Metal", value: describeMetal(f.metalType, f.karat)),
                .init(label: "Size", value: f.size),
                .init(label: "Weight", value: f.weight.isEmpty ? "—" : f.weight + " g"),
                .init(label: "At today's rates", value: todaysPrice.map(Money.pkr) ?? "Pending rates")
            ])
        } footer: { EmptyView() }
        .scrollDismissesKeyboard(.interactively)
        .keyboardDone()
        .disabled(saving)
        .background {
            Button(editing ? "Save changes" : "Save piece") { Task { await save() } }
                .keyboardShortcut("s", modifiers: .command).opacity(0).accessibilityHidden(true)
        }
        // The one action stays at the foot of a long form, with what the piece sells for today beside it.
        .actionBar(primary: ActionBar.Action(editing ? "Save changes" : "Save piece", isBusy: saving) { Task { await save() } },
                   summary: todaysPrice.map { $0 > 0 ? "At today's rates · \(Money.pkr($0))" : "At today's rates · Price N/A" })
        // What the web form's effect watches: the coin, the diamonds, the stones, the metals, the men's ring.
        .onChange(of: f.ruleKey) { _, _ in f.settle() }
    }

    // MARK: The piece

    private var categoryOptions: [StockKit.Category] {
        var out: [StockKit.Category] = StockKit.categories
        // A category the ERP's list no longer has stays selectable on the piece that carries it.
        if !f.categoryId.isEmpty && !out.contains(where: { $0.id == f.categoryId }) {
            out.append(StockKit.Category(id: f.categoryId, title: f.categoryId))
        }
        return out
    }

    private var metalOptions: [String] {
        var out: [String] = METAL_TYPES.map { $0.rawValue }
        if !out.contains(f.metalType) { out.append(f.metalType) }
        return out
    }

    /// The product form offers a karat for gold only (palladium's is the order form's and the sale's).
    private var karatOptions: [String] {
        var out: [String] = karatsFor(MetalType.gold).map { $0.rawValue }
        if !f.karat.isEmpty && !out.contains(f.karat) { out.append(f.karat) }
        return out
    }

    private var pieceSection: some View {
        Section {
            Picker("Category", selection: $f.categoryId) {
                if f.categoryId.isEmpty { Text("Choose").tag("") }
                ForEach(categoryOptions) { (c: StockKit.Category) in
                    Text(c.title).tag(c.id)
                }
            }
            // A fixed-price piece is named by its description (that is what the save writes into its name),
            // so the box that names the piece is whichever one the price mode uses.
            if f.fixed {
                TypedField("Description", text: $f.description, prompt: "e.g. Turkish silver ring with onyx stone", axis: .vertical)
                    .lineLimit(2...5)
            } else {
                TypedField("Name", text: $f.name, prompt: "Name (optional)")
            }
            Picker("Metal", selection: $f.metalType) {
                ForEach(metalOptions, id: \.self) { (m: String) in
                    Text(metalLabel(m)).tag(m)
                }
            }
            if f.metalType == "gold" {
                VStack(alignment: .leading, spacing: pt(6)) {
                    Text("Karat").font(.house(.caption)).foregroundStyle(.secondary)
                    Picker("Karat", selection: $f.karat) {
                        ForEach(karatOptions, id: \.self) { (k: String) in
                            Text(karatLabel(k)).tag(k)
                        }
                    }
                    .pickerStyle(.segmented)
                }
            }
        } header: {
            LedgerHeading(title: "The piece")
        } footer: {
            if !f.fixed {
                Text("Left blank, the name is made from the category and the SKU.")
            }
        }
    }

    private var platingOptions: [String] {
        var out: [String] = SalePlating.all
        if !f.platingType.isEmpty && !out.contains(f.platingType) { out.append(f.platingType) }
        return out
    }

    private var finishSection: some View {
        LedgerSection("925 Sterling Silver finish") {
            Picker("Plating", selection: $f.platingType) {
                Text("No plating").tag("")
                ForEach(platingOptions, id: \.self) { (p: String) in
                    Text(p).tag(p)
                }
            }
            if f.platingType == "Other" {
                TypedField("Describe the plating", text: $f.platingNote, prompt: "e.g. Rose gold plating")
            }
            Toggle("Nickel free", isOn: $f.nickelFree)
        }
    }

    /// A men's ring can carry a second metal, priced from the rate only (the web's "Second metal").
    private var secondMetalSection: some View {
        Section {
            Picker("Metal", selection: $f.secondMetal) {
                Text("None").tag("")
                ForEach(METAL_TYPES, id: \.rawValue) { (m: MetalType) in
                    Text(metalLabel(m)).tag(m.rawValue)
                }
            }
            if f.secondMetal == "gold" {
                Picker("Karat", selection: $f.secondKarat) {
                    if f.secondKarat.isEmpty { Text("Choose").tag("") }
                    ForEach(karatsFor(MetalType.gold), id: \.rawValue) { (k: KaratValue) in
                        Text(karatLabel(k)).tag(k.rawValue)
                    }
                }
            }
            if !f.secondMetal.isEmpty {
                NewOrderNumberRow(title: "Weight", text: $f.secondWeight, prompt: "e.g. 1.25", unit: "g")
            }
        } header: {
            LedgerHeading(title: "Second metal")
        } footer: {
            Text("Optional.")
        }
    }

    // MARK: Size

    /// A category with a scale picks its size from it (the web's SizePicker); any other category has no size.
    @ViewBuilder
    private var sizeSection: some View {
        if let scale = NewOrderSizes.scale(for: f.categoryId) {
            Section {
                if scale.multi {
                    ForEach(scale.parts) { (part: NewOrderSizes.Part) in
                        NewOrderSizeField(title: part.label, options: part.options, value: partBinding(scale, part))
                    }
                } else if let only = scale.parts.first {
                    NewOrderSizeField(title: "Size", options: only.options, value: $f.size)
                }
            } header: {
                LedgerHeading(title: "Size")
            } footer: {
                Text(scale.multi ? scale.label + ". Leave either blank if not applicable." : scale.label)
            }
        }
    }

    private func partBinding(_ scale: NewOrderSizes.Scale, _ part: NewOrderSizes.Part) -> Binding<String> {
        Binding(
            get: { NewOrderSizes.parse(f.size, legacyKey: scale.legacyPartKey)[part.key] ?? "" },
            set: { typed in
                var parsed = NewOrderSizes.parse(f.size, legacyKey: scale.legacyPartKey)
                parsed[part.key] = typed
                f.size = NewOrderSizes.compose(parsed, order: scale.parts.map { $0.key })
            }
        )
    }

    // MARK: Price

    private var priceSection: some View {
        Section {
            Picker("How it is priced", selection: $f.fixed) {
                Text("Weight × rate").tag(false)
                Text("Fixed price").tag(true)
            }
            .pickerStyle(.segmented)
            if f.fixed {
                NewOrderNumberRow(title: "Price (PKR)", text: $f.customPrice, prompt: "e.g. 15000", rupees: true)
                NewOrderNumberRow(title: "Reference rate per gram", text: $f.silverRate, prompt: "Optional")
            } else {
                NewOrderNumberRow(title: "Weight", text: $f.weight, prompt: "e.g. 5.75", unit: "g")
                if f.silver {
                    NewOrderNumberRow(title: "Rate per gram (PKR)", text: $f.silverRate, prompt: "e.g. 275")
                } else if !f.isGoldCoin {
                    NewOrderNumberRow(title: "Wastage (%)", text: $f.wastage, prompt: "e.g. 10")
                }
                if !f.isGoldCoin {
                    if !f.silver {
                        NewOrderNumberRow(title: "Making (PKR)", text: $f.making, prompt: "e.g. 5000", rupees: true)
                    }
                    NewOrderNumberRow(title: "Misc (PKR)", text: $f.miscCharges, prompt: "e.g. 250", rupees: true)
                }
            }
        } header: {
            LedgerHeading(title: "Price")
        } footer: {
            priceFooter
        }
    }

    @ViewBuilder
    private var priceFooter: some View {
        if f.fixed {
            Text("The reference rate is for the shop's own record only: it does not change the price.")
        } else if f.silver {
            Text("The rate is all-inclusive, for this piece. 0 uses the silver rate in settings.")
        } else if f.isGoldCoin {
            Text("A gold coin is sold by its weight alone: no making, wastage, stones or sundries.")
        }
    }

    /// What the piece sells for today, as the piece page will price it once saved (ERPCore's calculateProductCosts).
    private var todaysPrice: Double? {
        guard let rates = StockKit.rates(book.settings.value) else { return nil }
        return calculateProductCosts(f.priced, rates).totalPrice
    }

    // MARK: Diamonds and stones

    private var stonesSection: some View {
        LedgerSection("Diamonds and stones") {
            Toggle("Has diamonds", isOn: $f.hasDiamonds)
            if f.hasDiamonds {
                NewOrderNumberRow(title: "Diamonds (PKR)", text: $f.diamondCharges, prompt: "e.g. 50000", rupees: true)
                TypedField("Diamond details", text: $f.diamondDetails, prompt: "e.g. Centre 1ct VVS1, sides 12 × 0.05ct VS2", axis: .vertical)
                    .lineLimit(2...4)
            }
            Toggle("Has other stones", isOn: $f.hasStones)
            if f.hasStones {
                NewOrderNumberRow(title: "Stone weight", text: $f.stoneWeight, prompt: "e.g. 0.5", unit: "g")
                NewOrderNumberRow(title: "Stones (PKR)", text: $f.stoneCharges, prompt: "e.g. 15000", rupees: true)
                TypedField("Stone details", text: $f.stoneDetails, prompt: "e.g. 1 × ruby 2ct, and 2g gold accent", axis: .vertical)
                    .lineLimit(2...4)
            }
        }
    }

    // MARK: Photo

    /// The photo saves as soon as it is picked, on its own (the web uploads it the moment it is chosen too).
    @ViewBuilder
    private var photoSection: some View {
        if let original {
            Section {
                StockPiecePhotoField(sku: original.sku, name: original.name, imageUrl: original.imageUrl)
            } header: {
                LedgerHeading(title: "Photo")
            } footer: {
                Text("A photo saves as soon as it is picked or taken. Saving the form keeps the photo.")
            }
        } else {
            Section {
                Label("Add the photo once the piece is saved", systemImage: "photo")
                    .foregroundStyle(.secondary)
            } header: {
                LedgerHeading(title: "Photo")
            }
        }
    }

    // MARK: Saved

    private func savedPage(_ s: Saved) -> some View {
        #if os(macOS)
        macSavedPage(s)
        #else
        phoneSavedPage(s)
        #endif
    }

    private func phoneSavedPage(_ s: Saved) -> some View {
        List {
            Section {
                VStack(spacing: pt(8)) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.house(.largeTitle))
                        .imageScale(.large)
                        .foregroundStyle(Tone.settled.ink)
                    Text("Saved").font(.house(.title2).weight(.semibold))
                    Text("\(s.name) is in stock as \(s.sku).").foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, pt(8))
                .listRowBackground(Color.clear)
            }
            .houseRows()
            Section {
                StockPiecePhotoField(sku: s.sku, name: s.name, imageUrl: book.products.item(s.sku)?.imageUrl)
            } header: {
                LedgerHeading(title: "Photo")
            } footer: {
                Text("A photo saves as soon as it is picked or taken.")
            }
            .houseRows()
            Section {
                NavigationLink(value: Route(path: StockKit.piecePath(s.sku))) {
                    Label("Open \(s.sku)", systemImage: "arrow.up.right.square")
                }
                Button { startAnother() } label: {
                    Label("Add another piece", systemImage: "plus.square.on.square")
                }
            } footer: {
                Text("Another piece starts in the same category.")
            }
            .houseRows()
        }
        .listStyle(.insetGrouped)
    }

    /// The web's "Save & Add Another": a fresh form in the same category.
    private func startAnother() {
        var next = StockPieceFields()
        next.categoryId = f.categoryId
        next.settle()
        f = next
        failure = nil
        saved = nil
    }

    // MARK: Save

    private func save() async {
        // The last keys still held by a box (TypedField) are the piece's before it is sent.
        PendingTyping.flush()
        guard !saving else { return }
        SaleKeyboard.dismiss()
        if let problem = f.problem {
            failure = problem
            return
        }
        // An edit is not a sale: the sheet closes at once and the Outbox carries it. A new piece waits for its SKU.
        if let original {
            Outbox.shared.send(op: "updateProduct", fields: ["sku": original.sku, "piece": f.piece],
                               business: House.business, label: "Piece \(original.sku)")
            tick += 1
            SaveTap.play()
            dismiss()
            return
        }
        saving = true
        do {
            let out = try await ERPAPI.shared.write("addProduct", ["piece": f.piece, "batch": batch])
            batch = UUID().uuidString
            let doc: [String: Any] = out["product"] as? [String: Any] ?? [:]
            let newSku: String = doc["sku"] as? String ?? ""
            guard !newSku.isEmpty else {
                throw ERPAPI.Failure(status: 0, message: "Saved, but no SKU came back. Check Stock before adding it again.")
            }
            let made: Product? = newSku.isEmpty ? nil : DocJSON.decode(Product.self, id: newSku, data: doc)
            if let onCreated {
                guard let made else { throw ERPAPI.Failure(status: 0, message: "The piece was saved but its details were not returned. Check Stock before adding it again.") }
                onCreated(made)
            }
            tick += 1
            Motion.run(reduce: reduceMotion) { saved = Saved(sku: newSku, name: made?.name ?? newSku) }
        } catch {
            failure = error.localizedDescription
        }
        saving = false
    }
}

// MARK: What the form holds

/// Everything the product form edits (product-form.tsx `ProductFormData`), held as text so the boxes stay
/// editable. `piece` is what goes to the ERP, which checks it again with the form's own schema and shapes it
/// as the form's `processAndSubmit` does (lib/writes/products.ts `cleanProductForm`).
struct StockPieceFields: Equatable {
    /// lib/pricing.ts GOLD_COIN_CATEGORY_ID; lib/writes/products.ts MENS_RING_CATEGORY.
    static let goldCoin = "cat017"
    static let mensRing = "cat018"

    var name = ""
    var categoryId = ""
    /// The house's own metal: the silver house starts on silver, the gold house on gold.
    var metalType = House.metal
    /// A new piece opens on 21k, the karat the shop sells.
    var karat = "21k"
    var weight = ""
    /// Silver's all-in rate for this piece; a fixed price's reference rate.
    var silverRate = ""
    /// "" is no second metal (a men's ring only).
    var secondMetal = ""
    var secondKarat = ""
    var secondWeight = ""
    var wastage = "10"
    var making = ""
    var hasDiamonds = false
    /// A new piece opens with the stone fields in play, as on the web.
    var hasStones = true
    var stoneWeight = ""
    var diamondCharges = ""
    var stoneCharges = ""
    var miscCharges = ""
    var stoneDetails = ""
    var diamondDetails = ""
    /// `isCustomPrice`.
    var fixed = false
    var customPrice = ""
    var description = ""
    var size = ""
    var platingType = ""
    var platingNote = ""
    var nickelFree = false

    init() {}

    /// A piece's own figures, as the web form opens on them (`getSafeDefaultValues(p)`).
    init(_ p: Product) {
        name = p.name
        categoryId = p.categoryId
        metalType = p.metalType.rawValue.isEmpty ? House.metal : p.metalType.rawValue
        karat = p.karat?.rawValue ?? ""
        weight = Self.box(p.metalWeightG, 3)
        silverRate = Self.box(p.silverRatePerGram ?? 0, 2)
        secondMetal = p.secondaryMetalType?.rawValue ?? ""
        secondKarat = p.secondaryMetalKarat?.rawValue ?? ""
        secondWeight = Self.box(p.secondaryMetalWeightG ?? 0, 3)
        wastage = NewOrderFormat.trimmed(p.wastagePercentage, digits: 2)
        making = Self.box(p.makingCharges, 2)
        hasDiamonds = p.hasDiamonds
        hasStones = p.hasStones
        stoneWeight = Self.box(p.stoneWeightG, 3)
        diamondCharges = Self.box(p.diamondCharges, 2)
        stoneCharges = Self.box(p.stoneCharges, 2)
        miscCharges = Self.box(p.miscCharges, 2)
        stoneDetails = p.stoneDetails ?? ""
        diamondDetails = p.diamondDetails ?? ""
        fixed = p.isCustomPrice
        customPrice = Self.box(p.customPrice ?? 0, 2)
        description = p.description ?? ""
        size = p.size ?? ""
        platingType = p.platingType ?? ""
        platingNote = p.platingNote ?? ""
        nickelFree = p.nickelFree
    }

    /// What was said for a new piece (voice's `new_piece`, a `Partial<Product>`) over the form's defaults, as the
    /// web's `{ ...getSafeDefaultValues(), ...seed }`. The form's own rules then run as it opens (`settle`), as the
    /// web's effect does: there too a silver piece drops a spoken making, and the wastage goes to the standard one.
    mutating func fill(fromVoice seed: [String: Any]) {
        func number(_ key: String) -> Double? {
            if let n = seed[key] as? NSNumber { return n.doubleValue }
            if let t = seed[key] as? String { return ShopNumber.parse(t) }
            return nil
        }
        func text(_ key: String) -> String? { (seed[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }
        if let c = text("categoryId") { categoryId = c }
        if let k = text("karat") { karat = k.lowercased() }
        if let w = number("metalWeightG") { weight = Self.box(w, 3) }
        if let m = number("makingCharges") { making = Self.box(m, 2) }
        if let w = number("wastagePercentage") { wastage = NewOrderFormat.trimmed(w, digits: 2) }
        if let d = text("stoneDetails") { stoneDetails = d }
        if let c = number("stoneCharges") { stoneCharges = Self.box(c, 2) }
        if let z = text("size") { size = z }
        if let d = text("description") { description = d }
        if seed["isCustomPrice"] as? Bool == true {
            fixed = true
            if let price = number("customPrice") { customPrice = Self.box(price, 2) }
        }
    }

    /// A number in its box: blank for 0 (decisions.md "Number fields").
    private static func box(_ x: Double, _ digits: Int) -> String { NewOrderFormat.boxText(x, digits: digits) }

    private static func num(_ s: String) -> Double { NewOrderFormat.num(s) }
    private static func trim(_ s: String) -> String { NewOrderFormat.trim(s) }

    var isGoldCoin: Bool { categoryId == Self.goldCoin && metalType == "gold" }
    var isMensRing: Bool { categoryId == Self.mensRing }
    var silver: Bool { metalType == "silver" }

    /// What the web form's effect watches; any change runs `settle`.
    struct RuleKey: Equatable {
        let coin: Bool
        let diamonds: Bool
        let stones: Bool
        let mensRing: Bool
        let metal: String
        let second: String
    }

    var ruleKey: RuleKey {
        RuleKey(coin: isGoldCoin, diamonds: hasDiamonds, stones: hasStones, mensRing: isMensRing, metal: metalType, second: secondMetal)
    }

    /// The web form's effect, line for line: a gold coin carries nothing but its metal (and is 24k), silver has
    /// no wastage or making, no diamonds means no diamond charge, no stones no stone weight; a karat for gold
    /// only, a second metal on a men's ring only. `keepWastage` keeps a piece's own wastage as an edit opens.
    mutating func settle(keepWastage: Bool = false) {
        if isGoldCoin {
            hasDiamonds = false
            hasStones = false
            diamondCharges = ""
            wastage = "0"
            making = ""
            stoneCharges = ""
            miscCharges = ""
            stoneDetails = ""
            diamondDetails = ""
            stoneWeight = ""
            karat = "24k"
        } else if silver {
            wastage = "0"
            making = ""
        } else {
            if hasDiamonds {
                if !keepWastage { wastage = "25" }
            } else {
                if !keepWastage { wastage = "10" }
                diamondCharges = ""
                diamondDetails = ""
            }
            if !hasStones {
                stoneWeight = ""
                stoneDetails = ""
            }
        }

        if metalType != "gold" {
            karat = ""
        } else if karat.isEmpty {
            karat = "21k"
        }

        if !isMensRing && (!secondMetal.isEmpty || Self.num(secondWeight) != 0) {
            secondMetal = ""
            secondKarat = ""
            secondWeight = ""
        }
        if !secondMetal.isEmpty && secondMetal != "gold" {
            secondKarat = ""
        }
    }

    /// The first thing the web form would refuse (its zod schema, in its order), or nil.
    var problem: String? {
        if categoryId.isEmpty { return "Category is required" }
        let amounts: [(String, String)] = [
            ("Metal weight", weight), ("Rate per gram", silverRate), ("Secondary metal weight", secondWeight),
            ("Wastage", wastage), ("Making charges", making), ("Stone weight", stoneWeight),
            ("Diamond charges", diamondCharges), ("Stone charges", stoneCharges), ("Misc charges", miscCharges),
            ("Price", customPrice),
        ]
        for (label, text) in amounts where Self.num(text) < 0 {
            return "\(label) must be non-negative"
        }
        if Self.num(wastage) > 100 { return "Wastage must be between 0 and 100" }

        if fixed {
            if Self.trim(description).count < 3 { return "Description is required for custom priced items." }
            if Self.num(customPrice) <= 0 { return "A positive price is required." }
        }
        if !fixed && Self.num(weight) < 0.001 { return "Metal weight must be a positive number" }
        if !fixed {
            if metalType == "gold" && karat.isEmpty { return "Karat is required for gold items." }
            if secondMetal == "gold" && secondKarat.isEmpty { return "Karat is required for secondary gold metal." }
            if !secondMetal.isEmpty && Self.num(secondWeight) <= 0 { return "A positive weight is required for secondary metal." }
            if Self.num(stoneWeight) > Self.num(weight) + Self.num(secondWeight) {
                return "Stone weight cannot be greater than the total metal weight."
            }
        }
        return nil
    }

    /// The form's fields as the ERP's `piece`: every field it edits, numbers as numbers, a karat only when set.
    var piece: [String: Any] {
        var out: [String: Any] = [
            "name": Self.trim(name),
            "categoryId": categoryId,
            "metalType": metalType,
            "metalWeightG": Self.num(weight),
            "silverRatePerGram": Self.num(silverRate),
            "secondaryMetalType": secondMetal,
            "secondaryMetalKarat": secondKarat,
            "secondaryMetalWeightG": Self.num(secondWeight),
            "wastagePercentage": Self.num(wastage),
            "makingCharges": Self.num(making),
            "hasDiamonds": hasDiamonds,
            "hasStones": hasStones,
            "stoneWeightG": Self.num(stoneWeight),
            "diamondCharges": Self.num(diamondCharges),
            "stoneCharges": Self.num(stoneCharges),
            "miscCharges": Self.num(miscCharges),
            "stoneDetails": Self.trim(stoneDetails),
            "diamondDetails": Self.trim(diamondDetails),
            "isCustomPrice": fixed,
            "customPrice": Self.num(customPrice),
            "description": Self.trim(description),
            "size": Self.trim(size),
            "platingType": platingType,
            "platingNote": Self.trim(platingNote),
            "nickelFree": nickelFree,
        ]
        if !karat.isEmpty { out["karat"] = karat }
        return out
    }

    /// The piece as the ERP will price it once saved: the store's rules applied (a coin's charges at nothing,
    /// gold without a karat at 21k, a second metal on a men's ring only).
    var priced: PricedPiece {
        let coin = isGoldCoin
        let second: MetalType? = isMensRing && !secondMetal.isEmpty ? MetalType(rawValue: secondMetal) : nil
        let karatValue: KaratValue? = metalType == "gold" ? KaratValue(rawValue: karat.isEmpty ? "21k" : karat) : nil
        return PricedPiece(
            categoryId: categoryId,
            metalType: MetalType(rawValue: metalType),
            karat: karatValue,
            metalWeightG: Self.num(weight),
            secondaryMetalType: second,
            secondaryMetalKarat: second == .gold && !secondKarat.isEmpty ? KaratValue(rawValue: secondKarat) : nil,
            secondaryMetalWeightG: second == nil ? nil : Self.num(secondWeight),
            stoneWeightG: Self.num(stoneWeight),
            wastagePercentage: coin ? 0 : Self.num(wastage),
            makingCharges: coin ? 0 : Self.num(making),
            hasDiamonds: coin ? false : hasDiamonds,
            diamondCharges: coin || !hasDiamonds ? 0 : Self.num(diamondCharges),
            stoneCharges: coin ? 0 : Self.num(stoneCharges),
            miscCharges: coin ? 0 : Self.num(miscCharges),
            isCustomPrice: fixed,
            customPrice: fixed ? Self.num(customPrice) : nil,
            silverRatePerGram: Self.num(silverRate)
        )
    }
}

// MARK: The Mac's window

#if os(macOS)
extension StockPieceEditor {
    /// A document window (docs/features/mac-design.md): plain sections in one grouped form, no summary card, the price at
    /// today's rates and Save in the footer. ⌘S is the Piece menu's Save; Return saves from the footer; Cancel asks only
    /// when something was changed.
    @ViewBuilder
    var macForm: some View {
        Form {
            macPieceSection
            if f.silver { macFinishSection }
            if f.isMensRing && !f.fixed { macSecondMetalSection }
            macSizeSection
            macPriceSection
            if !f.fixed && !f.isGoldCoin { macStonesSection }
            macPhotoSection
        }
        .formStyle(.grouped)
        .frame(maxWidth: 720)
        .frame(maxWidth: .infinity)
        .disabled(saving)
        .onChange(of: f.ruleKey) { _, _ in f.settle() }
        .actionBar(primary: ActionBar.Action(editing ? "Save Changes" : "Save Piece", isBusy: saving) { Task { await save() } },
                   summary: todaysPrice.map { $0 > 0 ? "At today's rates \u{00B7} \(Money.pkr($0))" : "At today's rates \u{00B7} Price N/A" })
        .macRecordMenu(MacRecordMenu(title: "Piece", groups: [[
            MacAction(editing ? "Save Changes" : "Save Piece", symbol: "checkmark", shortcut: KeyboardShortcut("s", modifiers: .command),
                      enabled: !saving) { Task { await save() } },
        ]]))
        .confirmDestructive(isPresented: $confirmingCancel, title: "Discard your changes?",
                            message: editing ? "The piece stays as it was." : "The piece is not added.",
                            action: "Discard") { dismiss() }
    }

    /// Whether the form holds anything the person typed or changed: against the form as it opened.
    private var macChanged: Bool {
        var base: StockPieceFields
        if let original {
            base = StockPieceFields(original)
            base.settle(keepWastage: true)
        } else {
            base = StockPieceFields()
            base.settle()
        }
        return f != base
    }

    /// Cancel closes the window; with changes in it, it asks first.
    func macCancel() {
        if macChanged { confirmingCancel = true } else { dismiss() }
    }

    // MARK: The sections

    private var macPieceSection: some View {
        Section {
            Picker("Category", selection: $f.categoryId) {
                if f.categoryId.isEmpty { Text("Choose").tag("") }
                ForEach(categoryOptions) { (c: StockKit.Category) in
                    Text(c.title).tag(c.id)
                }
            }
            if f.fixed {
                TypedField("Description", text: $f.description, prompt: "e.g. Turkish silver ring with onyx stone", axis: .vertical)
                    .lineLimit(2...5)
            } else {
                TypedField("Name", text: $f.name, prompt: "Name (optional)")
            }
            Picker("Metal", selection: $f.metalType) {
                ForEach(metalOptions, id: \.self) { (m: String) in
                    Text(metalLabel(m)).tag(m)
                }
            }
            if f.metalType == "gold" {
                Picker("Karat", selection: $f.karat) {
                    ForEach(karatOptions, id: \.self) { (k: String) in
                        Text(karatLabel(k)).tag(k)
                    }
                }
            }
        } header: {
            Text("The Piece")
        } footer: {
            if !f.fixed {
                Text("Left blank, the name is made from the category and the SKU.")
            }
        }
    }

    private var macFinishSection: some View {
        Section("925 Sterling Silver Finish") {
            Picker("Plating", selection: $f.platingType) {
                Text("No plating").tag("")
                ForEach(platingOptions, id: \.self) { (p: String) in
                    Text(p).tag(p)
                }
            }
            if f.platingType == "Other" {
                TypedField("Describe the plating", text: $f.platingNote, prompt: "e.g. Rose gold plating")
            }
            Toggle("Nickel free", isOn: $f.nickelFree)
        }
    }

    private var macSecondMetalSection: some View {
        Section {
            Picker("Metal", selection: $f.secondMetal) {
                Text("None").tag("")
                ForEach(METAL_TYPES, id: \.rawValue) { (m: MetalType) in
                    Text(metalLabel(m)).tag(m.rawValue)
                }
            }
            if f.secondMetal == "gold" {
                Picker("Karat", selection: $f.secondKarat) {
                    if f.secondKarat.isEmpty { Text("Choose").tag("") }
                    ForEach(karatsFor(MetalType.gold), id: \.rawValue) { (k: KaratValue) in
                        Text(karatLabel(k)).tag(k.rawValue)
                    }
                }
            }
            if !f.secondMetal.isEmpty {
                NewOrderNumberRow(title: "Weight", text: $f.secondWeight, prompt: "e.g. 1.25", unit: "g")
            }
        } header: {
            Text("Second Metal")
        } footer: {
            Text("Optional.")
        }
    }

    @ViewBuilder
    private var macSizeSection: some View {
        if let scale = NewOrderSizes.scale(for: f.categoryId) {
            Section {
                if scale.multi {
                    ForEach(scale.parts) { (part: NewOrderSizes.Part) in
                        NewOrderSizeField(title: part.label, options: part.options, value: partBinding(scale, part))
                    }
                } else if let only = scale.parts.first {
                    NewOrderSizeField(title: "Size", options: only.options, value: $f.size)
                }
            } header: {
                Text("Size")
            } footer: {
                Text(scale.multi ? scale.label + ". Leave either blank if not applicable." : scale.label)
            }
        }
    }

    private var macPriceSection: some View {
        Section {
            Picker("How it is priced", selection: $f.fixed) {
                Text("Weight \u{00D7} rate").tag(false)
                Text("Fixed price").tag(true)
            }
            if f.fixed {
                NewOrderNumberRow(title: "Price (PKR)", text: $f.customPrice, prompt: "e.g. 15000", rupees: true)
                NewOrderNumberRow(title: "Reference rate per gram", text: $f.silverRate, prompt: "Optional")
            } else {
                NewOrderNumberRow(title: "Weight", text: $f.weight, prompt: "e.g. 5.75", unit: "g")
                if f.silver {
                    NewOrderNumberRow(title: "Rate per gram (PKR)", text: $f.silverRate, prompt: "e.g. 275")
                } else if !f.isGoldCoin {
                    NewOrderNumberRow(title: "Wastage (%)", text: $f.wastage, prompt: "e.g. 10")
                }
                if !f.isGoldCoin {
                    if !f.silver {
                        NewOrderNumberRow(title: "Making (PKR)", text: $f.making, prompt: "e.g. 5000", rupees: true)
                    }
                    NewOrderNumberRow(title: "Misc (PKR)", text: $f.miscCharges, prompt: "e.g. 250", rupees: true)
                }
            }
        } header: {
            Text("Price")
        } footer: {
            priceFooter
        }
    }

    private var macStonesSection: some View {
        Section("Diamonds and Stones") {
            Toggle("Has diamonds", isOn: $f.hasDiamonds)
            if f.hasDiamonds {
                NewOrderNumberRow(title: "Diamonds (PKR)", text: $f.diamondCharges, prompt: "e.g. 50000", rupees: true)
                TypedField("Diamond details", text: $f.diamondDetails, prompt: "e.g. Centre 1ct VVS1, sides 12 \u{00D7} 0.05ct VS2", axis: .vertical)
                    .lineLimit(2...4)
            }
            Toggle("Has other stones", isOn: $f.hasStones)
            if f.hasStones {
                NewOrderNumberRow(title: "Stone weight", text: $f.stoneWeight, prompt: "e.g. 0.5", unit: "g")
                NewOrderNumberRow(title: "Stones (PKR)", text: $f.stoneCharges, prompt: "e.g. 15000", rupees: true)
                TypedField("Stone details", text: $f.stoneDetails, prompt: "e.g. 1 \u{00D7} ruby 2ct, and 2g gold accent", axis: .vertical)
                    .lineLimit(2...4)
            }
        }
    }

    /// The photo saves as soon as it is picked or dropped, on its own; a new piece takes its photo once it is saved.
    @ViewBuilder
    private var macPhotoSection: some View {
        if let original {
            Section {
                StockPiecePhotoField(sku: original.sku, name: original.name, imageUrl: original.imageUrl)
            } header: {
                Text("Photo")
            } footer: {
                Text("A photo saves as soon as it is picked or dropped. Saving the form keeps the photo.")
            }
        } else {
            Section {
                Label("Add the photo once the piece is saved", systemImage: "photo")
                    .foregroundStyle(.secondary)
            } header: {
                Text("Photo")
            }
        }
    }

    // MARK: Saved

    /// Saved: said in a line, the photo to add, and where to go next. Add Another Piece is the footer's.
    private func macSavedPage(_ s: Saved) -> some View {
        Form {
            Section {
                Label("\(s.name) is in stock as \(s.sku).", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(Tone.settled.ink)
            }
            Section {
                StockPiecePhotoField(sku: s.sku, name: s.name, imageUrl: book.products.item(s.sku)?.imageUrl)
            } header: {
                Text("Photo")
            } footer: {
                Text("A photo saves as soon as it is picked or dropped.")
            }
            Section {
                NavigationLink(value: Route(path: StockKit.piecePath(s.sku))) {
                    Label("Open \(s.sku)", systemImage: "arrow.up.right.square")
                }
            }
        }
        .formStyle(.grouped)
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
        .actionBar(primary: ActionBar.Action("Add Another Piece", systemImage: "plus.square.on.square") { startAnother() },
                   summary: "Another piece starts in the same category.")
    }
}
#endif
