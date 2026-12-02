import Foundation
import ERPCore

// The order in progress, as the phone keeps it. The web keeps an unfinished order in Firestore
// (Drafts, decisions.md "Drafts") so it can be finished on another device; the phone keeps its own
// copy in UserDefaults ("erp.orderDraft"), so closing the screen, or the app, loses nothing, and sends
// the same to Drafts (NewOrderWebDraft). Nothing here decides money: prices and totals come from ERPCore
// (NewOrderMath), and the order is built exactly as the web's order form builds it.
//
// Numbers stay text while they are typed (a box holding "5." must stay "5."). Words (metal, karat,
// source) stay the ERP's own words so the draft is plain JSON.

extension KeyedDecodingContainer {
    /// A saved draft must open after an update that added a field: whatever is missing or odd takes
    /// its default instead of throwing the whole order away.
    fileprivate func orderField<T: Decodable>(_ key: Key, _ fallback: T) -> T {
        (try? decodeIfPresent(T.self, forKey: key)) ?? fallback
    }
}

// MARK: One piece

struct NewOrderPieceDraft: Codable, Equatable, Identifiable {
    var id = UUID()
    /// A category id ("cat001"), or "" for none.
    var category = ""
    var description = ""
    /// "gold", "palladium", "platinum" or "silver": a new piece starts on the house's own metal.
    var metal = House.metal
    /// Gold set in silver, a men's ring's metal option (lib/materials.ts SILVER_WITH_GOLD): `metal` stays "gold".
    var silverWithGold = false
    var karat = "21k"
    var weight = ""
    /// A new piece is priced from the rate with stones counted: that is almost every piece here.
    /// "Add stone details" starts off (owner, 2026-11-03); a piece that already has stone data comes back on.
    var hasStones = false
    var stoneWeight = ""
    var stoneDetails = ""
    var hasDiamonds = false
    var diamond = ""
    var diamondDetails = ""
    /// The percentage; the grams are worked out beside it (OrderFinalize).
    var wastage = "10"
    var making = ""
    var stones = ""
    var size = ""
    var platingType = ""
    var platingNote = ""
    var nickelFree = false
    var karigarId = ""
    var referenceSku = ""
    var sampleGiven = false
    var isCompleted = false
    var samplePhotoId: String?
    var sampleImageDataUri: String?
    var removePhoto = false
    /// Fixed price instead of weight × rate (the web's `isManualPrice`).
    var manual = false
    var manualPrice = ""
    /// Written by owners and staff; the ERP gives it back to owners only (roles.ts STAFF_HIDDEN_FIELDS).
    var adminNote = ""
    /// The sample picture, JPEG, at most about 120 KB (NewOrderPhotoCodec).
    var photo: Data?
    /// More reference pictures, after the first (up to `maxPhotos` in all), in order: ones already on the order and new JPEGs.
    var extras: [NewOrderExtraPhoto] = []
    /// The piece had more pictures on file, so an emptied list is sent as [] and clears them.
    var hadExtras = false
    /// A catalogue picture (https) picked to print on the bill; nil when none. Without one, `printReference` prints the
    /// piece's own first reference photo.
    var referenceImage: String?
    var printReference = false
    /// The order on file had a catalogue picture, so taking it off sends null.
    var hadReference = false

    /// Reference pictures a piece takes (lib/order-photos.ts MAX_PIECE_PHOTOS).
    static let maxPhotos = 8

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.orderField(.id, UUID())
        category = c.orderField(.category, "")
        description = c.orderField(.description, "")
        metal = c.orderField(.metal, House.metal)
        silverWithGold = c.orderField(.silverWithGold, false)
        karat = c.orderField(.karat, "21k")
        weight = c.orderField(.weight, "")
        hasStones = c.orderField(.hasStones, true)
        stoneWeight = c.orderField(.stoneWeight, "")
        stoneDetails = c.orderField(.stoneDetails, "")
        hasDiamonds = c.orderField(.hasDiamonds, false)
        diamond = c.orderField(.diamond, "")
        diamondDetails = c.orderField(.diamondDetails, "")
        wastage = c.orderField(.wastage, "10")
        making = c.orderField(.making, "")
        stones = c.orderField(.stones, "")
        size = c.orderField(.size, "")
        platingType = c.orderField(.platingType, "")
        platingNote = c.orderField(.platingNote, "")
        nickelFree = c.orderField(.nickelFree, false)
        karigarId = c.orderField(.karigarId, "")
        referenceSku = c.orderField(.referenceSku, "")
        sampleGiven = c.orderField(.sampleGiven, false)
        isCompleted = c.orderField(.isCompleted, false)
        samplePhotoId = try? c.decodeIfPresent(String.self, forKey: .samplePhotoId)
        sampleImageDataUri = try? c.decodeIfPresent(String.self, forKey: .sampleImageDataUri)
        removePhoto = c.orderField(.removePhoto, false)
        manual = c.orderField(.manual, false)
        manualPrice = c.orderField(.manualPrice, "")
        adminNote = c.orderField(.adminNote, "")
        photo = try? c.decodeIfPresent(Data.self, forKey: .photo)
        extras = (try? c.decodeIfPresent([NewOrderExtraPhoto].self, forKey: .extras)) ?? []
        hadExtras = c.orderField(.hadExtras, false)
        referenceImage = try? c.decodeIfPresent(String.self, forKey: .referenceImage)
        printReference = c.orderField(.printReference, false)
        hadReference = c.orderField(.hadReference, false)
    }
}

/// One of a piece's reference pictures after the first: filed already (`storedId`, a document in `order_photos`) or new
/// (`data`, a JPEG made by NewOrderPhotoCodec). `id` names it on this phone only (the draft's files, the list's rows).
struct NewOrderExtraPhoto: Codable, Equatable, Identifiable, Hashable {
    var id = UUID()
    var storedId: String?
    var data: Data?

    init(storedId: String? = nil, data: Data? = nil) {
        self.storedId = storedId
        self.data = data
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decodeIfPresent(UUID.self, forKey: .id)) ?? UUID()
        storedId = try? c.decodeIfPresent(String.self, forKey: .storedId)
        data = try? c.decodeIfPresent(Data.self, forKey: .data)
    }
}

// MARK: One exchange row

/// ERPCore's `ExchangeRow` as plain JSON (the row type itself is not Codable, and cannot be made so from here).
struct NewOrderExchangeDraft: Codable, Equatable, Identifiable {
    var id: String
    var description: String
    var karat: String
    var weightG: String
    var ratePerGram: String
    var value: String
    var valueTyped: Bool

    init(_ r: ExchangeRow) {
        id = r.id
        description = r.description
        karat = r.karat
        weightG = r.weightG
        ratePerGram = r.ratePerGram
        value = r.value
        valueTyped = r.valueTyped
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.orderField(.id, newExchangeRowId())
        description = c.orderField(.description, "")
        karat = c.orderField(.karat, "")
        weightG = c.orderField(.weightG, "")
        ratePerGram = c.orderField(.ratePerGram, "")
        value = c.orderField(.value, "")
        valueTyped = c.orderField(.valueTyped, false)
    }

    var row: ExchangeRow {
        ExchangeRow(id: id, description: description, karat: karat, weightG: weightG,
                    ratePerGram: ratePerGram, value: value, valueTyped: valueTyped)
    }

    static func blank() -> NewOrderExchangeDraft { NewOrderExchangeDraft(blankExchangeRow()) }

    var isBlank: Bool {
        description.isEmpty && karat.isEmpty && weightG.isEmpty && ratePerGram.isEmpty && value.isEmpty
    }
}

// MARK: The whole order

struct NewOrderDraft: Codable, Equatable {
    /// A customer picked from the book; "" when a name is being typed or none is given (a walk-in).
    var customerId = ""
    var customerName = ""
    var customerPhone = ""
    /// A `CUSTOMER_SOURCES` word, or "" for not specified.
    var source = ""
    var takenBy = ""
    /// What "Taken by" was started on (the signed-in person), once; nil until it has been. A name that is only
    /// this default is not something typed, so it does not make the order worth keeping.
    var takenByDefault: String?
    /// yyyy-MM-dd in Karachi, or "" for no date.
    var promised = ""
    var notes = ""
    var hideRates = false
    var pieces: [NewOrderPieceDraft] = []
    /// The rates this order is priced at, by `RateKey` word, as typed. Seeded from today's once; a
    /// draft that is continued keeps the rates it was quoted at.
    var rates: [String: String] = [:]
    var ratesSeeded = false
    var discount = ""
    var advance = ""
    /// A `PAYMENT_TYPES` word, or "" for not recorded.
    var advanceMethod = "Cash"
    var exchanges: [NewOrderExchangeDraft] = []
    var deliver = false
    var deliveryAddress = ""
    var deliveryCity = ""
    var deliveryName = ""
    var deliveryPhone = ""
    var deliveryNotes = ""
    var deliveryCharge = ""
    var deliveryExpected = ""
    /// The 24k rate now, per tola, for the shop's margin (owners and staff).
    var costTola = ""
    /// The photos were too many to keep on the phone with the rest.
    var photosLeftOut = false
    /// The pieces came from the sale in progress ("Create order" on New sale); once this order is saved the
    /// sale's own copy goes (the web clears the cart: leaving them behind would bill the same pieces twice).
    var fromSale = false

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        customerId = c.orderField(.customerId, "")
        customerName = c.orderField(.customerName, "")
        customerPhone = c.orderField(.customerPhone, "")
        source = c.orderField(.source, "")
        takenBy = c.orderField(.takenBy, "")
        takenByDefault = try? c.decodeIfPresent(String.self, forKey: .takenByDefault)
        promised = c.orderField(.promised, "")
        notes = c.orderField(.notes, "")
        hideRates = c.orderField(.hideRates, false)
        pieces = c.orderField(.pieces, [NewOrderPieceDraft]())
        rates = c.orderField(.rates, [String: String]())
        ratesSeeded = c.orderField(.ratesSeeded, false)
        discount = c.orderField(.discount, "")
        advance = c.orderField(.advance, "")
        advanceMethod = c.orderField(.advanceMethod, "Cash")
        exchanges = c.orderField(.exchanges, [NewOrderExchangeDraft]())
        deliver = c.orderField(.deliver, false)
        deliveryAddress = c.orderField(.deliveryAddress, "")
        deliveryCity = c.orderField(.deliveryCity, "")
        deliveryName = c.orderField(.deliveryName, "")
        deliveryPhone = c.orderField(.deliveryPhone, "")
        deliveryNotes = c.orderField(.deliveryNotes, "")
        deliveryCharge = c.orderField(.deliveryCharge, "")
        deliveryExpected = c.orderField(.deliveryExpected, "")
        costTola = c.orderField(.costTola, "")
        photosLeftOut = c.orderField(.photosLeftOut, false)
        fromSale = c.orderField(.fromSale, false)
        if exchanges.isEmpty { exchanges = [.blank()] }
    }

    /// A new order: fourteen days unless something else is agreed (DEFAULT_PROMISE_DAYS: blank meant
    /// the order was only chased once it was a week old), one empty exchange row, the advance in cash.
    static func fresh() -> NewOrderDraft {
        var d = NewOrderDraft()
        d.promised = NewOrderDay.after(DEFAULT_PROMISE_DAYS)
        d.exchanges = [.blank()]
        return d
    }

    /// Nothing typed yet: not worth keeping on the phone (the rates and the date are not typing).
    var isBlank: Bool {
        if !pieces.isEmpty || deliver || hideRates { return false }
        if !NewOrderFormat.trim(customerName).isEmpty || !customerPhone.isEmpty { return false }
        if !source.isEmpty || !notes.isEmpty { return false }
        if !takenBy.isEmpty && takenBy != takenByDefault { return false }
        if !discount.isEmpty || !advance.isEmpty || !costTola.isEmpty { return false }
        return exchanges.allSatisfy { $0.isBlank }
    }
}

// MARK: What the form does to the draft

// These are what the form's controls do, kept here and not in the views so the contract cases
// (apps/iphone/Packages/Contract) fill a draft through the very same code the screen runs.

extension NewOrderPieceDraft {
    /// The weight as typed, and the stones' weight while its box is ticked (a figure left in an unticked box
    /// is not in the price). Pricing, the wastage grams and the payload all read these two.
    var weightValue: Double { NewOrderFormat.num(weight) }
    var stoneWeightValue: Double { hasStones ? NewOrderFormat.num(stoneWeight) : 0 }

    /// Changing the metal moves the karat onto one that metal is sold in (24k palladium cannot be chosen).
    mutating func setMetal(_ next: String) {
        // "Silver with gold" is gold with the flag; any other choice drops the flag.
        silverWithGold = next == SILVER_WITH_GOLD
        metal = silverWithGold ? "gold" : next
        // The karats of the metal stored (silver with gold is gold's), not of the option's name, which lists none.
        let options = karatsFor(MetalType(rawValue: metal)).map { $0.rawValue }
        if !options.isEmpty && !options.contains(karat) {
            karat = options.contains("21k") ? "21k" : (options.last ?? "")
        }
    }
}

extension NewOrderDraft {
    /// The rates start as today's, once; a draft that is continued keeps the rates it was quoted at.
    mutating func seedRates(from settings: Settings) {
        rates = NewOrderMath.todaysRates(settings)
        ratesSeeded = true
    }

    /// Typing makes it a new customer again (the web's autocomplete does the same): only a pick from the
    /// list is a customer on file.
    mutating func typeCustomerName(_ typed: String) {
        guard typed != customerName else { return }
        customerName = typed
        customerId = ""
    }

    /// A pick from the list: their name and number, and the order's source starts as theirs if none was chosen.
    mutating func choose(_ c: Customer) {
        customerName = c.name
        customerId = c.id
        if let phone = c.phone, !phone.isEmpty { customerPhone = phone }
        if source.isEmpty, let s = c.source { source = s.rawValue }
    }

    /// A change to one exchange row; grams × rate refills the amount unless it was typed (ERPCore).
    mutating func patchExchange(_ id: String, _ patch: ExchangeRowPatch) {
        exchanges = exchanges.map { x in
            x.id == id ? NewOrderExchangeDraft(applyExchangeRowChange(x.row, patch)) : x
        }
    }

    /// "Taken by" starts on the signed-in person, once, for a new order (decisions.md "Signed-in defaults";
    /// order-form.tsx `takenBy: me`): only a default, always shown and changeable. It is a name from the house's
    /// list, and a name that is not on the list (an old draft's free text) is let go when the house has a list.
    mutating func settleTakenBy(person: String?, list: [String]) {
        if !list.isEmpty && !takenBy.isEmpty && !list.contains(takenBy) { takenBy = "" }
        guard takenByDefault == nil else { return }
        // No auto-assign (owner, 2026-11-16): Taken by starts empty and someone picks it; `person` is no longer used.
        takenByDefault = ""
    }

    mutating func duplicatePiece(_ id: UUID) {
        guard let i = pieces.firstIndex(where: { $0.id == id }) else { return }
        var copy = pieces[i]
        copy.id = UUID()
        pieces.insert(copy, at: i + 1)
    }
}

// MARK: From a sale

// "Create order" on the sale sends the same basket to the bench instead of the till
// (sale-page.tsx: /orders/add?fromCart=1; order-form.tsx `cartItemToOrderItem`): the pieces become the
// order's pieces, and the person it is for comes with them. What stays with the sale is the sale's own: its
// discount, exchange, payments, typed rates and notes (the web carries none of them either), and the piece's
// picture and miscellaneous charge, which an order has no place for.

extension NewOrderPieceDraft {
    /// A line of the sale as a piece of the order. A fixed price keeps its weight. A piece described for one bill
    /// (NEW-…) has no stock number, so it is no reference (lib/sku.ts stockSku). Palladium keeps its karat, which
    /// the web's seed drops (and then prices at the flat rate).
    init(fromSale line: SaleLine) {
        self.init()
        category = line.categoryId
        description = line.name
        metal = line.metalType.isEmpty ? House.metal : line.metalType
        let karats = karatsFor(MetalType(rawValue: metal)).map { $0.rawValue }
        if !karats.isEmpty {
            let kept = line.karat ?? ""
            karat = karats.contains(kept) ? kept : (metal == "gold" ? "21k" : (karats.last ?? ""))
        }
        weight = NewOrderFormat.boxText(line.metalWeightG, digits: 3)
        hasStones = line.hasStones
        stoneWeight = NewOrderFormat.boxText(line.stoneWeightG, digits: 3)
        stoneDetails = line.stoneDetails ?? ""
        hasDiamonds = line.hasDiamonds
        diamond = NewOrderFormat.boxText(line.diamondCharges)
        diamondDetails = line.diamondDetails ?? ""
        wastage = NewOrderFormat.boxText(line.wastagePercentage, digits: 4)
        making = NewOrderFormat.boxText(line.makingCharges)
        stones = NewOrderFormat.boxText(line.stoneCharges)
        size = line.size ?? ""
        platingType = line.platingType ?? ""
        platingNote = line.platingNote ?? ""
        nickelFree = line.nickelFree
        referenceSku = line.stockSku ?? ""
        sampleImageDataUri = line.imageUrl
        manual = line.isCustomPrice
        manualPrice = line.isCustomPrice ? NewOrderFormat.boxText(line.customPrice ?? 0) : ""
    }
}

extension NewOrderDraft {
    /// A new order from the sale in progress: its pieces and its customer, marked as from the sale.
    static func seeded(from sale: SaleDraft) -> NewOrderDraft {
        var d = NewOrderDraft.fresh()
        d.pieces = sale.lines.map { NewOrderPieceDraft(fromSale: $0) }
        d.customerId = sale.customerId ?? ""
        d.customerName = sale.customerName
        d.customerPhone = sale.customerPhone
        d.fromSale = true
        return d
    }
}

extension NewOrderDraftStore {
    /// Seeds the phone's order draft from the sale (the New order screen takes it back as it opens, `?resume=1`).
    /// It replaces the phone's copy: release an order in progress to Drafts first (SaleForm.createOrder).
    static func startFromSale(_ sale: SaleDraft) {
        save(NewOrderDraft.seeded(from: sale), now: true)
    }

    /// An order of its own is half typed on this phone (not one already made from a sale).
    static var orderInProgress: Bool {
        guard let d = load() else { return false }
        return !d.fromSale
    }
}

// MARK: On the phone

/// One serial queue, so a write that was already on its way can never land after a newer one (or after
/// a clear), and the encoding stays off the main thread. The photos are files in Application Support (per
/// business), not part of the UserDefaults value: all of UserDefaults is read into memory at launch.
enum NewOrderDraftStore {
    /// Per business (BizKey): an order begun in one business is never opened in another.
    static var key: String { BizKey("erp.orderDraft") }
    private static func key(for business: String) -> String { BizKey("erp.orderDraft", business) }

    /// More than this much of photos and they are left out, so the rest of the order is always kept.
    private static let ceiling = 12_000_000

    private static let queue = DispatchQueue(label: "erp.orderDraft", qos: .utility)

    private static func photoDir(_ business: String) -> URL? {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("erp-drafts", isDirectory: true)
            .appendingPathComponent(business.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? String($0) : "_" }.joined(), isDirectory: true)
            .appendingPathComponent("order-photos", isDirectory: true)
    }

    static func load(business: String? = nil) -> NewOrderDraft? {
        let biz = business ?? House.id
        return queue.sync {
            // A write still waiting out its pause is made first, so a read never sees an older draft than was typed.
            waitingLock.lock()
            let pending = waiting.removeValue(forKey: biz)
            waitingLock.unlock()
            if let pending { write(pending, biz) }
            guard let data = UserDefaults.standard.data(forKey: key(for: biz)),
                  var draft = try? JSONDecoder().decode(NewOrderDraft.self, from: data),
                  !draft.isBlank else { return nil }
            // Photos kept as files are put back; an old draft that still carries its photos keeps them.
            if let dir = photoDir(biz) {
                for i in draft.pieces.indices where draft.pieces[i].photo == nil {
                    draft.pieces[i].photo = try? Data(contentsOf: dir.appendingPathComponent(draft.pieces[i].id.uuidString))
                }
                for i in draft.pieces.indices {
                    for j in draft.pieces[i].extras.indices where draft.pieces[i].extras[j].storedId == nil && draft.pieces[i].extras[j].data == nil {
                        let name = "\(draft.pieces[i].id.uuidString)-\(draft.pieces[i].extras[j].id.uuidString)"
                        draft.pieces[i].extras[j].data = try? Data(contentsOf: dir.appendingPathComponent(name))
                    }
                    // A picture left out of the draft is gone, not an empty slot.
                    draft.pieces[i].extras.removeAll { $0.storedId == nil && $0.data == nil }
                }
            }
            return draft
        }
    }

    /// The newest draft waiting for the queue, per business: a burst of keys is one write, the last (the encode can
    /// be heavy, and the form saves at every change).
    private static let waitingLock = NSLock()
    private static var waiting: [String: NewOrderDraft] = [:]
    /// The businesses that have a write already on its way (see `save`).
    private static var scheduledWrites = Set<String>()

    /// `now` is for the moment the screen or the app is going away: the write is still off the main thread (the
    /// encode can be heavy), under a few seconds the phone lends so it finishes after the app has left.
    static func save(_ draft: NewOrderDraft, now: Bool = false, business: String? = nil) {
        // A screen passes the business it was opened in, so leaving after a switch never writes into the next one.
        let biz = business ?? (now ? BusinessSwitchPin.id() : House.id)
        if now {
            waitingLock.lock(); waiting[biz] = nil; waitingLock.unlock()
            #if os(iOS)
            ProcessInfo.processInfo.performExpiringActivity(withReason: "erp.orderDraft") { expired in
                guard !expired else { return }
                queue.sync { write(draft, biz) }
            }
            #else
            // The Linux contract run (Packages/Contract) has no expiring activity: the write is simply made.
            queue.sync { write(draft, biz) }
            #endif
        } else {
            // One write per pause in the typing, not one per key: the newest draft waits here, and the first key of a
            // burst schedules the single write that takes it. (The encode and the file checks stay off the main thread;
            // the app leaving or the screen going writes at once, `now`.)
            waitingLock.lock()
            waiting[biz] = draft
            let scheduled = !scheduledWrites.insert(biz).inserted
            waitingLock.unlock()
            if scheduled { return }
            queue.asyncAfter(deadline: .now() + 0.35) {
                waitingLock.lock()
                scheduledWrites.remove(biz)
                let next = waiting.removeValue(forKey: biz)
                waitingLock.unlock()
                if let next { write(next, biz) }
            }
        }
    }

    static func clear(business: String? = nil) {
        let biz = business ?? House.id
        waitingLock.lock(); waiting[biz] = nil; waitingLock.unlock()
        queue.sync {
            UserDefaults.standard.removeObject(forKey: key(for: biz))
            if let dir = photoDir(biz) { try? FileManager.default.removeItem(at: dir) }
        }
    }

    private static func write(_ draft: NewOrderDraft, _ biz: String) {
        let k = key(for: biz)
        let dir = photoDir(biz)
        if draft.isBlank {
            UserDefaults.standard.removeObject(forKey: k)
            if let dir { try? FileManager.default.removeItem(at: dir) }
            return
        }
        var lite = draft
        let total = draft.pieces.reduce(0) { $0 + ($1.photo?.count ?? 0) + $1.extras.reduce(0) { $0 + ($1.data?.count ?? 0) } }
        let keepPhotos = total <= ceiling
        if !keepPhotos { lite.photosLeftOut = true }
        if let dir {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            var kept = Set<String>()
            if keepPhotos {
                func keep(_ photo: Data, as name: String) {
                    kept.insert(name)
                    let url = dir.appendingPathComponent(name)
                    if (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) != photo.count {
                        try? photo.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                    }
                }
                for p in draft.pieces {
                    if let photo = p.photo { keep(photo, as: p.id.uuidString) }
                    for e in p.extras { if let data = e.data { keep(data, as: "\(p.id.uuidString)-\(e.id.uuidString)") } }
                }
            }
            // A photo whose piece is gone (or left out) is not kept on the phone.
            for f in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [] where !kept.contains(f) {
                try? FileManager.default.removeItem(at: dir.appendingPathComponent(f))
            }
            lite.pieces = lite.pieces.map { p in var q = p; q.photo = nil; for j in q.extras.indices { q.extras[j].data = nil }; return q }
        } else if !keepPhotos {
            lite.pieces = lite.pieces.map { p in var q = p; q.photo = nil; for j in q.extras.indices { q.extras[j].data = nil }; return q }
        }
        guard let data = try? JSONEncoder().encode(lite) else { return }
        UserDefaults.standard.set(data, forKey: k)
    }
}
