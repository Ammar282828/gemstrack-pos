import Foundation
import ERPCore

// What the order form works out, and what it sends. Every figure is ERPCore's (Pricing, Exchange,
// WalkIn, Margin) arranged the way order-form.tsx arranges them: `priceOfItem`, `liveEstimate`
// (subtotal, discount, advance, exchange, grand total) and `onSubmit`'s `orderToSave`. Money is whole
// rupees (ERPCore MoneyRound, lib/money-round.ts): each line rounded where it is worked out, the totals
// sums of rounded lines; create-order.ts rounds what it is sent the same way, so what the phone shows is
// what the book will hold.

enum NewOrderMath {
    struct Totals {
        /// Each piece's price as it stands, in order (the shop's margin reads them).
        var prices: [Double] = []
        var subtotal = 0.0
        /// Never more than the subtotal: a discount cannot turn a sale into a debt.
        var discount = 0.0
        var advance = 0.0
        /// The exchange rows' total.
        var exchange = 0.0
        /// Pieces less discount, advance and exchange: what is still owed. This is the order's `grandTotal`.
        var balance = 0.0
    }

    private static func num(_ s: String) -> Double { NewOrderFormat.num(s) }
    private static func trim(_ s: String) -> String { NewOrderFormat.trim(s) }

    // MARK: Rates

    /// Today's rates as the boxes hold them, every key (the order stamps the seven the server keeps).
    static func todaysRates(_ s: Settings) -> [String: String] {
        let all = s.rates
        var out: [String: String] = [:]
        for key in RATE_KEYS {
            out[key.rawValue] = NewOrderFormat.boxText(all[key] ?? 0, digits: 2)
        }
        return out
    }

    /// The rate card this order is priced at: the four gold rates and the two palladium grades as typed,
    /// and the flat palladium and platinum rates from the shop. Silver has one all-in rate (it holds the making
    /// and wastage); the order's own box wins and a blank one is the shop's (order-form.tsx `ratesForOrder`, `silverRate`).
    static func formRates(_ d: NewOrderDraft, _ settings: Settings?) -> PricingRates {
        func typed(_ k: RateKey) -> Double { num(d.rates[k.rawValue] ?? "") }
        return PricingRates(
            goldRatePerGram24k: typed(.goldRatePerGram24k),
            goldRatePerGram22k: typed(.goldRatePerGram22k),
            goldRatePerGram21k: typed(.goldRatePerGram21k),
            goldRatePerGram18k: typed(.goldRatePerGram18k),
            palladiumRatePerGram: settings?.palladiumRatePerGram ?? 0,
            palladiumRatePerGram18k: typed(.palladiumRatePerGram18k),
            palladiumRatePerGram12k: typed(.palladiumRatePerGram12k),
            platinumRatePerGram: settings?.platinumRatePerGram ?? 0,
            silverRatePerGram: typed(.silverRatePerGram) > 0 ? typed(.silverRatePerGram) : (settings?.silverRatePerGram ?? 0)
        )
    }

    // MARK: The book

    /// Customers who are people: not removed, not the old "Walk-in Customer" records (lib/walk-in.ts).
    static func people(_ all: [Customer]) -> [Customer] {
        all.filter { ($0.deletedAt ?? "").isEmpty && !isWalkInName($0.name) }
    }

    // MARK: One piece

    /// Wastage typed in grams (the karigar's "6.500 + 0.650") as the percentage the order keeps: the grams
    /// are on the metal less its stones (OrderFinalize), to eight places so it prices exactly those grams.
    static func wastageText(grams typed: String, weight: Double, stoneWeight: Double) -> String {
        NewOrderFormat.boxText(wastagePercentFor(num(typed), weight, stoneWeight), digits: 8)
    }

    /// The piece as pricing reads it. Stone weight, diamond charges and a stone's weight count only
    /// while their boxes are ticked, so a figure typed and then unticked cannot sit hidden in a price.
    /// Wastage and making are silver's own rate (pricing.ts), so they are never asked of silver.
    static func priced(_ p: NewOrderPieceDraft) -> PricedPiece {
        let metal = MetalType(rawValue: p.metal)
        let silver = metal == .silver
        return PricedPiece(
            categoryId: nil,
            metalType: metal,
            karat: metalHasKarat(metal) ? KaratValue(rawValue: p.karat) : nil,
            metalWeightG: p.weightValue,
            stoneWeightG: p.stoneWeightValue,
            wastagePercentage: silver ? 0 : num(p.wastage),
            makingCharges: silver ? 0 : num(p.making),
            hasDiamonds: p.hasDiamonds,
            diamondCharges: p.hasDiamonds ? num(p.diamond) : 0,
            stoneCharges: num(p.stones),
            miscCharges: 0
        )
    }

    /// `priceOfItem` (lib/order-estimate.ts orderItemPrice): a fixed price is that price, in whole rupees;
    /// a weighed piece with no weight yet is nothing.
    static func price(_ p: NewOrderPieceDraft, _ rates: PricingRates) -> Double {
        if p.manual { return rupees(num(p.manualPrice)) }
        if num(p.weight) <= 0 { return 0 }
        return calculateProductCosts(priced(p), rates).totalPrice
    }

    // MARK: The figures

    /// `liveEstimate`.
    static func totals(_ d: NewOrderDraft, _ settings: Settings?) -> Totals {
        let rates = formRates(d, settings)
        var t = Totals()
        for p in d.pieces {
            let x = price(p, rates)
            t.prices.append(x)
            t.subtotal += x
        }
        t.discount = max(0, min(t.subtotal, rupees(num(d.discount))))
        t.advance = rupees(num(d.advance))
        t.exchange = exchangeTotal(exchangesFromRows(d.exchanges.map { $0.row }))
        t.balance = t.subtotal - t.discount - (t.advance + t.exchange)
        return t
    }

    /// What the web's schema refuses (`orderFormSchema`), in its words; nil when the order can be saved.
    /// `takenBy` is the house's list of counter names: the name must be on it (empty list: any name).
    private static func unreadableFigure(_ d: NewOrderDraft) -> Bool {
        let u = NewOrderFormat.unreadable
        return u(d.discount) || u(d.advance) || d.rates.values.contains(where: u)
            || d.exchanges.contains(where: { u($0.weightG) || u($0.ratePerGram) || u($0.value) })
            || d.pieces.contains(where: { u($0.weight) || u($0.stoneWeight) || u($0.wastage) || u($0.making) || u($0.stones) || u($0.manualPrice) })
    }

    /// `nameOptional`: an edit of an order the customer placed online, which no one at the counter took.
    static func problem(_ d: NewOrderDraft, takenBy: [String] = [], nameOptional: Bool = false) -> String? {
        if d.pieces.isEmpty { return "Add at least one piece to the order." }
        for (i, p) in d.pieces.enumerated() {
            let who = "Piece \(i + 1)"
            if trim(p.description).count < 3 { return "\(who): Description is required." }
            if p.manual {
                if num(p.manualPrice) <= 0 { return "\(who): Manual price must be greater than 0." }
            } else if num(p.weight) <= 0 {
                return "\(who): Weight must be a positive number."
            }
        }
        if unreadableFigure(d) {
            return "A figure is not a number (discount, advance, a rate, a weight or an exchange). Retype it, or clear it."
        }
        let goldKarats = Set(d.pieces.filter { $0.metal == "gold" }.map { $0.karat })
        for k in ["18k", "21k", "22k", "24k"] where goldKarats.contains(k) {
            if num(d.rates["goldRatePerGram" + k] ?? "") <= 0 {
                return "A positive gold rate is required for each gold karat type present in the order."
            }
        }
        // No order without a name (owner, 2026-11-16; src/lib/taken-by.ts): nothing fills it in, so the person chooses.
        if trim(d.takenBy).isEmpty && !nameOptional { return "Choose who took this order under Taken by." }
        if !takenBy.isEmpty && !trim(d.takenBy).isEmpty && !takenBy.contains(trim(d.takenBy)) {
            return "Taken by: Choose a name from the list"
        }
        if num(d.discount) < 0 || num(d.advance) < 0 { return "The discount and the advance can't be negative." }
        // The web drops a delivery with no address without a word; the phone says so.
        if d.deliver && trim(d.deliveryAddress).isEmpty { return "Delivery is ticked but has no address." }
        return nil
    }

    // MARK: What is sent

    private static func put(_ o: inout [String: Any], _ key: String, _ text: String) {
        let t = trim(text)
        if !t.isEmpty { o[key] = t }
    }

    /// One piece as `onSubmit` builds it: the form's fields plus the estimate (`metalCost`, `wastageCost`,
    /// `totalEstimate`), karat only for a metal that has one and plating only for silver (`stripMeaninglessKarat`). The
    /// sample picture goes as a data URI; createOrder moves it to `order_photos` in the same commit
    /// (lib/order-photos.ts splitItemPhotos). The instructions for the karigar go from owners and staff alike
    /// (staff write it; the ERP gives it back to owners only, roles.ts).
    static func item(_ p: NewOrderPieceDraft, rates: PricingRates, photo: Bool) -> [String: Any] {
        let metal = MetalType(rawValue: p.metal)
        let silver = metal == .silver
        let costs: ProductCosts = p.manual ? ProductCosts(totalPrice: rupees(num(p.manualPrice))) : calculateProductCosts(priced(p), rates)
        var o: [String: Any] = [:]
        o["description"] = trim(p.description)
        o["metalType"] = p.metal
        // A men's ring of gold set in silver (lib/materials.ts): priced as its gold, the bill says so.
        if p.silverWithGold && metal == .gold { o["silverWithGold"] = true }
        o["estimatedWeightG"] = num(p.weight)
        o["wastagePercentage"] = num(p.wastage)
        // The piece's money fields in whole rupees, as create-order.ts keeps them (PIECE_MONEY).
        o["makingCharges"] = silver ? 0.0 : rupees(num(p.making))
        o["diamondCharges"] = p.hasDiamonds ? rupees(num(p.diamond)) : 0.0
        o["stoneCharges"] = rupees(num(p.stones))
        o["hasDiamonds"] = p.hasDiamonds
        o["hasStones"] = p.hasStones
        o["stoneWeightG"] = p.stoneWeightValue
        o["sampleGiven"] = p.sampleGiven
        o["isCompleted"] = p.isCompleted
        o["isManualPrice"] = p.manual
        o["manualPrice"] = p.manual ? rupees(num(p.manualPrice)) : 0.0
        o["metalCost"] = NewOrderFormat.finite(costs.metalCost)
        o["wastageCost"] = NewOrderFormat.finite(costs.wastageCost)
        o["totalEstimate"] = NewOrderFormat.finite(costs.totalPrice)
        put(&o, "itemCategory", p.category)
        put(&o, "referenceSku", p.referenceSku)
        // The catalogue picture to print beside the piece on the bill; none picked prints the piece's own first photo.
        if let ref = p.referenceImage, !trim(ref).isEmpty {
            o["referenceImage"] = trim(ref)
        } else if p.hadReference {
            o["referenceImage"] = NSNull()
        }
        o["printReference"] = p.printReference
        put(&o, "size", p.size)
        put(&o, "karigarId", p.karigarId)
        // Karat stays for any metal that has one (gold, and palladium's 18k and 12k, which price differently):
        // lib/order-estimate.ts stripMeaninglessKarat.
        if metalHasKarat(metal) { put(&o, "karat", p.karat) }
        if p.hasStones { put(&o, "stoneDetails", p.stoneDetails) }
        if p.hasDiamonds { put(&o, "diamondDetails", p.diamondDetails) }
        if silver {
            put(&o, "platingType", p.platingType)
            if p.platingType == "Other" { put(&o, "platingNote", p.platingNote) }
            o["nickelFree"] = p.nickelFree
        }
        put(&o, "adminNote", p.adminNote)
        if photo, let data = p.photo {
            o["sampleImageDataUri"] = "data:image/jpeg;base64," + data.base64EncodedString()
        } else if photo, p.removePhoto {
            o["sampleImageDataUri"] = NSNull()
            o["samplePhotoId"] = NSNull()
        } else if photo, (p.samplePhotoId ?? "").isEmpty, let uri = p.sampleImageDataUri, !uri.isEmpty {
            // A piece whose picture is already a document keeps it: resending the bytes only makes the server compare them.
            o["sampleImageDataUri"] = uri
        }
        // The other reference pictures, in order: a filed one by its document, a new one inline (splitItemPhotos moves it
        // out in the same commit). An emptied list on an edit is sent as [] so the pictures on file go.
        if photo {
            let more: [[String: Any]] = p.extras.compactMap { e -> [String: Any]? in
                if let id = e.storedId, !id.isEmpty { return ["id": id] }
                if let data = e.data { return ["dataUri": "data:image/jpeg;base64," + data.base64EncodedString()] }
                return nil
            }
            if !more.isEmpty || p.hadExtras { o["extraPhotos"] = more }
        }
        return o
    }

    /// The rate card stored on the order so it prices the same for ever (all nine, as the form sends them;
    /// the server keeps seven and fills a missing one from the shop's).
    static func ratesApplied(_ r: PricingRates) -> [String: Any] {
        var o: [String: Any] = [:]
        o["goldRatePerGram18k"] = r.goldRatePerGram18k
        o["goldRatePerGram21k"] = r.goldRatePerGram21k
        o["goldRatePerGram22k"] = r.goldRatePerGram22k
        o["goldRatePerGram24k"] = r.goldRatePerGram24k
        o["palladiumRatePerGram"] = r.palladiumRatePerGram
        o["palladiumRatePerGram18k"] = r.palladiumRatePerGram18k
        o["palladiumRatePerGram12k"] = r.palladiumRatePerGram12k
        o["platinumRatePerGram"] = r.platinumRatePerGram
        o["silverRatePerGram"] = r.silverRatePerGram
        return o
    }

    private static func exchangeDict(_ e: ExchangeEntry) -> [String: Any] {
        var o: [String: Any] = [:]
        o["description"] = e.description
        o["value"] = NewOrderFormat.finite(e.value)
        if let k = e.karat, !k.isEmpty { o["karat"] = k }
        if let w = e.weightG, w > 0 { o["weightG"] = w }
        if let r = e.ratePerGram, r > 0 { o["ratePerGram"] = r }
        return o
    }

    /// The 24k rate now, per gram, from what was typed per tola (the way the bazaar quotes it).
    static func costRatePerGram(_ d: NewOrderDraft) -> Double {
        let tola = num(d.costTola)
        return tola > 0 ? tola / NewOrderWords.gramsPerTola : 0
    }

    /// Who the order is for. A customer picked from the book is theirs; a typed number already on file is
    /// that customer (lib/walk-in.ts: typing instead of tapping no longer copies anyone); a typed name is a
    /// new customer the server makes; a number alone is "Customer - <number>" (createOrder); nothing is a
    /// walk-in, which is no customer at all. The placeholder name is never sent: createOrder would make a
    /// customer of it.
    private static func addCustomer(_ d: NewOrderDraft, _ customers: [Customer], into o: inout [String: Any]) {
        let r = resolveSaleCustomer(
            selectedId: d.customerId.isEmpty ? nil : d.customerId,
            typedName: d.customerName,
            typedPhone: d.customerPhone,
            customers: customers
        )
        let phone = trim(d.customerPhone)
        if let id = r.id {
            o["customerId"] = id
            if !trim(r.name).isEmpty { o["customerName"] = trim(r.name) }
            let contact = phone.isEmpty ? trim(r.phone) : phone
            if !contact.isEmpty { o["customerContact"] = pakistanE164(contact) }
        } else {
            let typed = isWalkInName(d.customerName) ? "" : trim(d.customerName)
            if !typed.isEmpty { o["customerName"] = typed }
            if !phone.isEmpty { o["customerContact"] = pakistanE164(phone) }
        }
    }

    /// What the screen hands `ERPAPI.write("createOrder", …)`: the fields of the op, which are `{ order }`.
    static func request(_ d: NewOrderDraft, settings: Settings, customers: [Customer]) -> [String: Any] {
        ["order": order(d, settings: settings, customers: customers)]
    }

    /// The order exactly as `orderToSave` builds it (`createOrder`'s `order`).
    static func order(_ d: NewOrderDraft, settings: Settings, customers: [Customer]) -> [String: Any] {
        let rates = formRates(d, settings)
        let t = totals(d, settings)
        var o: [String: Any] = [:]
        o["items"] = d.pieces.map { item($0, rates: rates, photo: true) }
        o["ratesApplied"] = ratesApplied(rates)
        if d.hideRates { o["hideRates"] = true }
        put(&o, "takenBy", d.takenBy)
        o["advancePayment"] = t.advance
        if t.advance > 0 && !d.advanceMethod.isEmpty { o["advanceMethod"] = d.advanceMethod }
        let ex = orderExchangeFields(exchangesFromRows(d.exchanges.map { $0.row }))
        o["exchanges"] = ex.exchanges.map { exchangeDict($0) }
        o["advanceInExchangeDescription"] = ex.advanceInExchangeDescription
        o["advanceInExchangeValue"] = NewOrderFormat.finite(ex.advanceInExchangeValue)
        let perGram = costRatePerGram(d)
        // The shop's own 24k rate for its margin: owners and staff, never the customer (decisions.md "Margin").
        if perGram > 0 { o["costRate24k"] = perGram }
        o["subtotal"] = NewOrderFormat.finite(t.subtotal)
        o["discountAmount"] = NewOrderFormat.finite(t.discount)
        o["grandTotal"] = NewOrderFormat.finite(t.balance)
        addCustomer(d, customers, into: &o)
        if !d.source.isEmpty { o["source"] = d.source }
        // Absent rather than "" when blank, so orderTiming falls through to the age rule.
        if !d.promised.isEmpty { o["promisedDate"] = d.promised }
        put(&o, "notes", d.notes)
        let address = trim(d.deliveryAddress)
        if d.deliver && !address.isEmpty {
            var del: [String: Any] = [:]
            del["required"] = true
            del["address"] = address
            put(&del, "city", d.deliveryCity)
            put(&del, "contactName", d.deliveryName)
            put(&del, "contactPhone", d.deliveryPhone)
            put(&del, "notes", d.deliveryNotes)
            put(&del, "expectedDate", d.deliveryExpected)
            let charge = rupees(num(d.deliveryCharge))
            if charge > 0 { del["charge"] = charge }
            o["delivery"] = del
        }
        return o
    }

    // MARK: The shop's margin (owners and staff)

    /// SHOP-ONLY (owners and staff): what the shop earns on this order as it stands, from ERPCore's `orderMargin` over the
    /// order read back as an Order (the live prices stand in for the saved ones). Never on anything a
    /// customer sees.
    static func margin(_ d: NewOrderDraft, _ settings: Settings?, _ t: Totals) -> Margin? {
        guard let settings else { return nil }
        let rates = formRates(d, settings)
        var doc: [String: Any] = [:]
        doc["items"] = d.pieces.map { item($0, rates: rates, photo: false) }
        doc["subtotal"] = NewOrderFormat.finite(t.subtotal)
        doc["discountAmount"] = NewOrderFormat.finite(t.discount)
        let perGram = costRatePerGram(d)
        if perGram > 0 { doc["costRate24k"] = perGram }
        guard let order = DocJSON.decode(Order.self, id: "draft", data: doc) else { return nil }
        return orderMargin(order, prices: t.prices, settings: House.margin)
    }
}
