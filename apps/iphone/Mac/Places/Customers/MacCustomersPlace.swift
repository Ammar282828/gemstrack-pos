#if os(macOS)
import SwiftUI
import ERPCore

// Customers as a Mac place (docs/features/mac-design.md, "Customers"): a sortable, multi-select table of everyone on
// file (Name, Phone, City, Last sale, Spent, Owed, Came from; the sizes are the inspector's), the saved lists Owe Us and
// Recent from the sidebar, a summary bar, the picked customer in the inspector, and the Customer menu. The toolbar is New
// and, for an owner, one Tidy Up menu; the picked customer's actions are the inspector's, the menu bar's and the right-click
// menu's. It replaces the hub's plain table and the Overview page. What a customer owes and has spent is CustomerKit's (the ERP's one figure, lib/owed.ts);
// removing, merging and cleaning up are the owner's, through the same sheets and writes as the iPhone.

/// One customer as a row of the table.
struct MacCustomersRow: Identifiable {
    let customer: Customer
    let name: String
    let phone: String
    let city: String
    let lastAt: String
    let spent: Double
    let owed: Double
    let source: String
    let ring: String
    /// How many sales they have had, for the row's second line.
    let sales: Int
    var id: String { customer.id }

    init(_ c: Customer, stats: CustomerKit.Stats?) {
        customer = c
        name = CustomerKit.shown(c)
        phone = CustomerKit.filled(c.phone) ?? ""
        city = CustomerKit.filled(c.city) ?? ""
        lastAt = stats?.lastAt ?? ""
        spent = stats?.spent ?? 0
        owed = stats?.owed ?? 0
        source = c.source.map { (s: CustomerSource) -> String in CustomerKit.sourceLabel(s) } ?? ""
        ring = CustomerKit.filled(c.ringSize) ?? ""
        sales = stats?.count ?? 0
    }
}

/// How the list is ordered: the iPhone's groups (Owing money, Recent, Quiet) to start, or one flat run by a column.
enum MacCustomersSort: String, CaseIterable, Identifiable {
    case group, name, spent, owed, lastSale
    var id: String { rawValue }
    var title: String {
        switch self {
        case .group: return "Owing, Recent, Quiet"
        case .name: return "Name"
        case .spent: return "Spent"
        case .owed: return "Amount Owed"
        case .lastSale: return "Last Sale"
        }
    }
}

/// One section of the list, with its heading and a hint ("no sale in a year").
struct MacCustomersGroup: Identifiable {
    let id: String
    let title: String
    let hint: String?
    let rows: [MacCustomersRow]
}

/// What every customer owes and has bought, worked out once per change of the books.
struct MacCustomersBooks {
    let owed: Owed
    let stats: [String: CustomerKit.Stats]
}

/// A customer's latest invoices and orders, for the inspector.
struct MacCustomersRecent {
    let invoices: [Invoice]
    let invoiceCount: Int
    let orders: [Order]
    let orderCount: Int
}

private struct MacCustomersEdit: Identifiable {
    let id: String
}

struct MacCustomersPlace: View {
    /// "/customers" or a saved list of it ("/customers?list=owe").
    let path: String

    @Environment(Book.self) private var book
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL
    @Environment(\.openPlaceWindow) private var openPlace
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var query = ""
    @State private var sort: MacCustomersSort
    @State private var selection = Set<String>()
    /// List or Cards (the toolbar's control, View › as List / as Cards).
    @MacDefault("mac.customers.view") private var layoutRaw = "table"
    // Kept outside the place (MacMemos), so a click back to it in the sidebar finds its figures made.
    private var reckoned: Memo<MacCustomersBooks> { MacMemos.memo("customers.books", path) }
    private var made: Memo<[MacCustomersRow]> { MacMemos.memo("customers.rows", path) }
    private var ordered: Memo<[MacCustomersGroup]> { MacMemos.memo("customers.groups", path) }
    private var nearby: Memo<MacCustomersRecent> { MacMemos.memo("customers.recent", path) }
    @State private var adding = false
    @State private var editing: MacCustomersEdit?
    @State private var merging = false
    @State private var cleaning = false
    @State private var deletion: OwnerDeletion?
    @State private var note: Note?
    @State private var pushed: Route?

    init(path: String) {
        self.path = path
        let list = MacLists.list(in: path)
        // Owe Us runs by what is owed and Recent by the last sale: each its own order, so neither opens under a heading.
        let first: MacCustomersSort = list == "owe" ? .owed : (list == "recent" ? .lastSale : .group)
        _sort = State(initialValue: first)
    }

    private var listId: String? { MacLists.list(in: path) }

    /// Staff see no money (docs/decisions.md#staff-see-no-money, roles.ts `seesMoney`: owners only): no Spent or Owed
    /// amounts, no sums, and no order by them. The groups stay, as the web's list keeps them.
    private var seesMoney: Bool { session.seesMoney }

    /// The sort as drawn: one by money falls back to the groups for a person who sees none.
    private var shownSort: MacCustomersSort { !seesMoney && (sort == .spent || sort == .owed) ? .group : sort }

    private var sortChoices: [MacCustomersSort] {
        seesMoney ? MacCustomersSort.allCases : MacCustomersSort.allCases.filter { $0 != .spent && $0 != .owed }
    }

    private var loaded: Bool {
        book.customers.loaded && book.invoices.loaded && book.orders.loaded && (!session.isOwner || book.hisaab.loaded)
    }

    private var failure: String? {
        book.customers.error ?? book.invoices.error ?? book.orders.error ?? (session.isOwner ? book.hisaab.error : nil)
    }

    private var title: String {
        let lists = MacLists.lists(for: "/customers")
        return lists.first { (l: MacSavedList) in l.id == listId }?.title ?? "Customers"
    }

    var body: some View {
        let b = reckon()
        let groups = tableRows(b)
        let rows = groups.flatMap { (g: MacCustomersGroup) in g.rows }
        ShelfState(loaded: loaded, error: failure, offline: book.customers.offline || book.invoices.offline) {
            table(groups, rows, b)
        }
        .navigationTitle(title)
        .navigationSubtitle(loaded ? "\(rows.count) customer\(rows.count == 1 ? "" : "s")" : "")
        .macSearchable(text: $query, prompt: "Search Customers")
        .macInspector { inspector(b) }
        .toolbar { toolbar }
        .macRecordMenu(MacRecordMenu(title: "Customer", groups: actionGroups(for: selection)))
        // The Filter menu's sort, for View (the menu bar has every command the toolbar has; Tidy Up is the Customer menu's).
        .macViewFilters([MacViewFilter(title: "Sort By",
                                       options: sortChoices.map { MacViewFilterOption(value: $0.rawValue, title: $0.title) },
                                       selected: sort.rawValue) { (v: String) in sort = MacCustomersSort(rawValue: v) ?? sort }])
        .sheet(isPresented: $adding) { MacCustomersNewSheet { (id: String) in created(id) } }
        .sheet(item: $editing) { (e: MacCustomersEdit) in editSheet(e.id) }
        .sheet(isPresented: $merging) { CustomerMergeSheet().presentationSizing(.page) }
        .sheet(isPresented: $cleaning) { CustomerSpamSheet().presentationSizing(.page) }
        .sheet(item: $deletion) { (d: OwnerDeletion) in
            OwnerDeleteCodeSheet(deletion: d) {}
                .presentationSizing(.form)
        }
        .noteToast($note)
        .navigationDestination(item: $pushed) { (r: Route) in PlaceScreen(path: r.path) }
        .task {
            book.customers.need()
            book.invoices.need()
            book.orders.need()
            if session.isOwner { book.hisaab.need() }
        }
    }

    // MARK: Worked out once per change of the books

    private func reckon() -> MacCustomersBooks {
        let key = [book.customers.revision, book.invoices.revision, book.orders.revision, book.hisaab.revision, session.isOwner ? 1 : 0]
        return reckoned(key) {
            let ledger: [HisaabEntry]? = session.isOwner ? book.hisaab.items : nil
            let owed = CustomerKit.owed(invoices: book.invoices.items, customers: book.customers.items, ledger: ledger)
            let stats = CustomerKit.stats(invoices: book.invoices.items, orders: book.orders.items, owed: owed)
            return MacCustomersBooks(owed: owed, stats: stats)
        }
    }

    private func tableRows(_ b: MacCustomersBooks) -> [MacCustomersGroup] {
        let list = listId
        let key = [book.customers.revision, book.invoices.revision, book.orders.revision, book.hisaab.revision,
                   session.isOwner ? 1 : 0, query.hashValue, (list ?? "").hashValue]
        let rows = made(key) {
            let people = MacLists.customers(book.customers.items, list: list, invoices: book.invoices.items)
            var out: [MacCustomersRow] = []
            out.reserveCapacity(people.count)
            for c in people where CustomerKit.matches(c, query) {
                out.append(MacCustomersRow(c, stats: b.stats[c.id]))
            }
            return out
        }
        // The sort alone only puts the same rows in another order.
        return ordered(key + [shownSort.hashValue, Int(Date().timeIntervalSince1970 / 3_600)]) { groups(rows) }
    }

    /// The rows in the chosen order: grouped as the iPhone's list is (most owed first, then the latest buyers, then A to Z),
    /// or one flat run by a column.
    private func groups(_ rows: [MacCustomersRow]) -> [MacCustomersGroup] {
        switch shownSort {
        case .group:
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = ERPDate.karachi
            let now = Date()
            let cutoff = ERPDate.iso(calendar.date(byAdding: .month, value: -CustomerKit.dormantAfterMonths, to: now) ?? now)
            var owing: [MacCustomersRow] = []
            var active: [MacCustomersRow] = []
            var quiet: [MacCustomersRow] = []
            for r in rows {
                if r.owed >= 1 { owing.append(r) } else if !r.lastAt.isEmpty && r.lastAt >= cutoff { active.append(r) } else { quiet.append(r) }
            }
            // Staff see no customer's spending or balance (decision "Staff see no money"): those who owe sit with the recent ones.
            if !session.seesMoney { active += owing; owing = [] }
            owing.sort { $0.owed > $1.owed }
            active.sort { $0.lastAt > $1.lastAt }
            quiet.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            return [MacCustomersGroup(id: "owing", title: "Owing money", hint: nil, rows: owing),
                    MacCustomersGroup(id: "recent", title: "Recent", hint: nil, rows: active),
                    MacCustomersGroup(id: "quiet", title: "Quiet", hint: "no sale in a year", rows: quiet)]
                .filter { !$0.rows.isEmpty }
        case .name:
            return [flat(rows.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending })]
        case .spent:
            return [flat(rows.sorted { $0.spent > $1.spent })]
        case .owed:
            return [flat(rows.sorted { $0.owed > $1.owed })]
        case .lastSale:
            return [flat(rows.sorted { $0.lastAt > $1.lastAt })]
        }
    }

    private func flat(_ rows: [MacCustomersRow]) -> MacCustomersGroup {
        MacCustomersGroup(id: "all", title: "", hint: nil, rows: rows)
    }

    private func recent(for id: String) -> MacCustomersRecent {
        nearby([book.invoices.revision, book.orders.revision, id.hashValue]) {
            // The shelves hold the newest first.
            let invoices = book.invoices.items.filter { (i: Invoice) in i.customerId == id }
            let orders = book.orders.items.filter { (o: Order) in o.customerId == id }
            return MacCustomersRecent(invoices: Array(invoices.prefix(6)), invoiceCount: invoices.count,
                                      orders: Array(orders.prefix(6)), orderCount: orders.count)
        }
    }

    // MARK: The table

    private func table(_ groups: [MacCustomersGroup], _ rows: [MacCustomersRow], _ b: MacCustomersBooks) -> some View {
        let grouped = shownSort == .group
        let sections = groups.map { (g: MacCustomersGroup) -> MacRecordSection<MacCustomersRow> in
            MacRecordSection(id: g.id, title: grouped ? g.title : "", count: g.rows.count, trailing: grouped ? g.hint : nil,
                             items: g.rows)
        }
        let books = book
        let money = seesMoney
        return MacRecordCollection(layout: layoutRaw == "cards" ? .cards : .list, sections: sections, selection: $selection,
                                   staggerKey: path,
                                   open: { (ids: Set<String>) in for id in ids.sorted().prefix(5) { go(CustomerKit.route(id)) } },
                                   // ⌘C: the picked customers as lines, name and number ("Ayesha Khan · 0300 1234567"); never
                                   // what they spent.
                                   lines: { (ids: Set<String>) -> [String] in
                                       ids.sorted().compactMap { books.customers.item($0) }.map { (c: Customer) -> String in
                                           [CustomerKit.shown(c), CustomerKit.filled(c.phone) ?? c.altPhone ?? ""]
                                               .filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
                                       }
                                   },
                                   dragText: { (r: MacCustomersRow) -> String in
                                       [r.name, r.phone].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
                                   }) { (r: MacCustomersRow) in
            if layoutRaw == "cards" {
                MacCustomerCard(row: r, seesMoney: money)
            } else {
                MacCustomersListRow(row: r, seesMoney: money)
            }
        } menu: { (ids: Set<String>) in
            contextItems(ids)
        }
        .overlay { if rows.isEmpty { emptyState } }
        .macSummaryBar(summary(rows, b))
    }

    @ViewBuilder
    private var emptyState: some View {
        if !CustomerKit.trim(query).isEmpty {
            ContentUnavailableView.search(text: query)
        } else if listId == "owe" {
            ContentUnavailableView("Nobody owes you", systemImage: "checkmark.circle", description: Text("Every customer is settled."))
        } else if listId == "recent" {
            ContentUnavailableView("No recent buyers", systemImage: "clock", description: Text("Nobody has bought in the last 90 days."))
        } else {
            ContentUnavailableView("No Customers Yet", systemImage: "person.2", description: Text("Add one with New Customer in the toolbar or the Customer menu."))
        }
    }

    private func summary(_ rows: [MacCustomersRow], _ b: MacCustomersBooks) -> [String] {
        guard seesMoney else {
            return [selection.count > 1 ? "\(selection.count) selected" : "\(rows.count) customer\(rows.count == 1 ? "" : "s")"]
        }
        if selection.count > 1 {
            let picked = rows.filter { (r: MacCustomersRow) in selection.contains(r.id) }
            let owed = picked.reduce(0.0) { (sum: Double, r: MacCustomersRow) in sum + r.owed }
            let spent = picked.reduce(0.0) { (sum: Double, r: MacCustomersRow) in sum + r.spent }
            var parts = ["\(picked.count) selected"]
            if owed >= 1 { parts.append("\(Money.pkrLac(owed, digits: 1)) owed") }
            if spent > 0 { parts.append("\(Money.pkrLac(spent, digits: 1)) spent") }
            return parts
        }
        var parts = ["\(rows.count) customer\(rows.count == 1 ? "" : "s")"]
        let whole = listId == nil && CustomerKit.trim(query).isEmpty
        // The whole book says the ERP's one figure, walk-ins and typed names in it; a list or a search says what its rows owe.
        let owed = whole ? b.owed.total : rows.reduce(0.0) { (sum: Double, r: MacCustomersRow) in sum + r.owed }
        if owed >= 1 { parts.append("\(Money.pkrLac(owed, digits: 1)) owed") }
        if whole {
            if b.owed.walkIn >= 1 { parts.append("walk-ins \(Money.pkrLac(b.owed.walkIn, digits: 1))") }
            if b.owed.nameOnly >= 1 { parts.append("typed names \(Money.pkrLac(b.owed.nameOnly, digits: 1))") }
            if session.isOwner && b.owed.ledger >= 1 { parts.append("hisaab \(Money.pkrLac(b.owed.ledger, digits: 1))") }
        }
        return parts
    }

    // MARK: Opening

    /// A customer, or what belongs to them, in a window of its own; in the main window's detail where windows are not offered.
    private func go(_ route: Route) {
        if let openPlace { openPlace(route) } else { pushed = route }
    }

    /// The customer just saved: their window opens, and the row is picked once the book brings them.
    private func created(_ id: String) {
        guard !id.isEmpty else { return }
        selection = [id]
        go(CustomerKit.route(id))
    }

    // MARK: The actions, declared once

    private func customer(_ ids: Set<String>) -> Customer? {
        guard ids.count == 1, let id = ids.first, let c = book.customers.item(id), !CustomerKit.isRemoved(c) else { return nil }
        return c
    }

    private var newAction: MacAction {
        MacAction("New Customer…", symbol: "person.badge.plus",
                  id: "new") { adding = true }
    }

    private func actionGroups(for ids: Set<String>) -> [[MacAction]] {
        let one = customer(ids)
        let owner = session.isOwner
        var groups: [[MacAction]] = [[newAction]]
        if owner { groups.append([editAction(one)]) }
        groups.append(contactActions(one, hisaab: owner))
        if owner {
            groups.append([mergeAction, cleanAction])
            groups.append([removeAction(one)])
        }
        return groups
    }

    private func editAction(_ one: Customer?) -> MacAction {
        MacAction("Edit…", symbol: "pencil",
                  enabled: one != nil, id: "edit") {
            if let one { editing = MacCustomersEdit(id: one.id) }
        }
    }

    private func contactActions(_ one: Customer?, hisaab: Bool) -> [MacAction] {
        let call = one.flatMap { (c: Customer) -> URL? in CustomerKit.callURL(c.phone) }
        let whatsApp = one.flatMap { (c: Customer) -> URL? in CustomerKit.whatsAppURL(c.phone) }
        let message = one.flatMap { (c: Customer) -> URL? in CustomerKit.messageURL(c.phone) }
        var out: [MacAction] = [
            MacAction("Call", symbol: "phone", enabled: call != nil, id: "call") { if let call { openURL(call) } },
            MacAction("WhatsApp", symbol: "message", enabled: whatsApp != nil, id: "whatsapp") { if let whatsApp { openURL(whatsApp) } },
            MacAction("Message", symbol: "text.bubble", enabled: message != nil, id: "message") { if let message { openURL(message) } },
            // The end of the one Contact order (MacContact): the number the customer page reaches, as text.
            MacContact.copyNumber(one.map { (c: Customer) -> String in
                MacContact.number(CustomerKit.filled(c.phone) ?? c.altPhone, customerId: c.id, customerName: nil)
            } ?? ""),
        ]
        if hisaab {
            out.append(MacAction("Open Hisaab", symbol: "book.closed", enabled: one != nil, id: "hisaab") {
                if let one { go(Route(path: CustomerKit.hisaabPath(one.id))) }
            })
        }
        return out
    }

    private var mergeAction: MacAction {
        MacAction("Merge Duplicates…", symbol: "person.2", id: "merge") { merging = true }
    }

    private var cleanAction: MacAction {
        MacAction("Clean Up Spam…", symbol: "person.crop.circle.badge.xmark", id: "clean") { cleaning = true }
    }

    private func removeAction(_ one: Customer?) -> MacAction {
        MacAction("Remove Customer…", symbol: "person.badge.minus", shortcut: KeyboardShortcut(.delete, modifiers: .command),
                  role: .destructive, enabled: one != nil, id: "remove") {
            if let one { askToRemove(one) }
        }
    }

    /// Says what stays with them before it asks for the code, then hides them: the customer page's own words and write.
    private func askToRemove(_ c: Customer) {
        let invoices = book.invoices.items.filter { (i: Invoice) in i.customerId == c.id }.count
        let orders = book.orders.items.filter { (o: Order) in o.customerId == c.id }.count
        let rows = session.isOwner
            ? book.hisaab.items.filter { (e: HisaabEntry) in e.entityType == .customer && e.entityId == c.id }.count
            : 0
        let owed = reckon().stats[c.id]?.owed ?? 0
        let counts = CustomerMergeCounts(invoices: invoices, orders: orders, hisaab: rows, given: 0)
        deletion = CustomerKit.macRemoval(of: c, counts: counts, owing: owed) {
            Note.show(Note(title: "\(CustomerKit.shown(c)) removed", detail: "Settings, then Recently removed, puts them back."),
                      in: $note, reduce: reduceMotion)
        }
    }

    // MARK: Menus, toolbar, sheets

    @ViewBuilder
    private func contextItems(_ ids: Set<String>) -> some View {
        if ids.isEmpty {
            MacActionItems(groups: [[newAction]])
        } else {
            MacActionItems(groups: actionGroups(for: ids))
            Divider()
            Button("Open in New Window") { for id in ids.prefix(5) { go(CustomerKit.route(id)) } }
            Button("Copy Phone Number") {
                if let c = customer(ids) { UIPasteboard.general.string = CustomerKit.filled(c.phone) ?? "" }
            }
            .disabled(customer(ids).flatMap { (c: Customer) -> String? in CustomerKit.filled(c.phone) } == nil)
        }
    }

    /// New and the one Filter menu, as every list has them. Merging and cleaning up (the owner's, about the whole book and not
    /// one customer) are the bottom of that menu.
    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            MacLayoutPicker(selection: $layoutRaw, choices: [.list, .cards])
        }
        ToolbarItemGroup(placement: .automatic) {
            Button { adding = true } label: { Label("New Customer", systemImage: "plus") }
                .help("New customer (also in the Customer menu)")
            sortMenu
        }
    }

    /// The one Filter menu of the place: how the list is ordered, and for an owner Tidy Up.
    private var sortMenu: some View {
        Menu {
            Picker("Sort By", selection: $sort) {
                ForEach(sortChoices) { (o: MacCustomersSort) in Text(o.title).tag(o) }
            }
            .pickerStyle(.inline)
            if session.isOwner {
                Section("Tidy Up") {
                    MacActionMenuItem(action: mergeAction)
                    MacActionMenuItem(action: cleanAction)
                }
            }
        } label: {
            Label("Filter", systemImage: "line.3.horizontal.decrease.circle")
        }
        .help("Order the list; for an owner, merge duplicates or clean up spam")
    }

    private func editSheet(_ id: String) -> some View {
        NavigationStack {
            EditCustomer(id: id)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { editing = nil }
                    }
                }
        }
        .frame(minWidth: 560, idealWidth: 720, minHeight: 520, idealHeight: 640)
    }

    // MARK: The inspector

    @ViewBuilder
    private func inspector(_ b: MacCustomersBooks) -> some View {
        if let c = customer(selection) {
            MacCustomersInspector(
                customer: c,
                owed: b.stats[c.id]?.owed ?? 0,
                recent: recent(for: c.id),
                actions: contactActions(c, hisaab: session.isOwner),
                open: { (r: Route) in go(r) },
                seesMoney: seesMoney)
        } else if selection.count > 1 {
            MacInspectorEmpty(title: "\(selection.count) Customers Selected",
                              detail: seesMoney ? "Pick one to see what they owe and how to reach them." : "Pick one to see how to reach them.")
        } else {
            MacInspectorEmpty(title: "No Customer Selected",
                              detail: seesMoney ? "Pick a customer to see what they owe, their sales and orders, and how to reach them."
                                                : "Pick a customer to see their sales and orders, and how to reach them.")
        }
    }
}

// MARK: - The inspector's panel

/// The picked customer as the iPhone's page has them: the monogram and name over the number, what they owe as the big figure,
/// Call, WhatsApp, Message and Hisaab as rounded buttons, then their details, sizes and latest records as cards.
private struct MacCustomersInspector: View {
    let customer: Customer
    let owed: Double
    let recent: MacCustomersRecent
    let actions: [MacAction]
    let open: (Route) -> Void
    /// An owner's: what they owe, and each record's amount (staff see the records, not the money).
    var seesMoney = true

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                head
                // Store credit held for them (decision "Store credit"; owners only, drawn by the card itself).
                StoreCreditNotice(customerId: customer.id)
                contactSection
                sizesSection
                invoicesSection
                ordersSection
            }
            .padding(12)
        }
        .macGround()
    }

    private var head: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 12) {
                Monogram(name: CustomerKit.shown(customer), size: Monogram.Size.hero)
                VStack(alignment: .leading, spacing: 3) {
                    Text(CustomerKit.shown(customer))
                        .font(.house(.title3).weight(.semibold)).lineLimit(2).textSelection(.enabled)
                    if let phone = CustomerKit.filled(customer.phone) {
                        Text(phone).font(.house(.callout)).foregroundStyle(.secondary).monospacedDigit().textSelection(.enabled)
                    }
                }
                Spacer(minLength: 0)
            }
            if seesMoney, owed >= 1 {
                Divider()
                VStack(alignment: .leading, spacing: 4) {
                    Text("Owed to you").font(.house(.callout)).foregroundStyle(.secondary)
                    HeroAmount(amount: owed, tone: Tone.owed.color)
                }
            }
            buttons
        }
        .ledgerCard()
    }

    private var buttons: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 8, alignment: .leading)], alignment: .leading, spacing: 8) {
            ForEach(actions) { (a: MacAction) in
                QuickAction(title: a.title, symbol: a.symbol ?? "circle", action: a.perform)
                    .disabled(!a.enabled)
                    .help(a.help)
            }
        }
    }

    @ViewBuilder
    private var contactSection: some View {
        let c = customer
        let address = [c.address, c.city, c.country].compactMap { (s: String?) -> String? in CustomerKit.filled(s) }.joined(separator: ", ")
        let any = CustomerKit.filled(c.phone) != nil || CustomerKit.filled(c.altPhone) != nil || CustomerKit.filled(c.email) != nil
            || !address.isEmpty || c.source != nil
        if any {
            MacInspectorCard(title: "Contact") {
                if let v = CustomerKit.filled(c.phone) { LabeledContent("Phone", value: v) }
                if let v = CustomerKit.filled(c.altPhone) { LabeledContent("Second number", value: v) }
                if let v = CustomerKit.filled(c.email) { LabeledContent("Email", value: v) }
                if !address.isEmpty { LabeledContent("Address", value: address) }
                if let s = c.source { LabeledContent("Came from", value: CustomerKit.sourceLabel(s)) }
            }
        }
    }

    @ViewBuilder
    private var sizesSection: some View {
        let ring = CustomerKit.filled(customer.ringSize)
        let bangle = CustomerKit.filled(customer.bangleSize)
        let bracelet = CustomerKit.filled(customer.braceletSize)
        let chain = CustomerKit.filled(customer.chainLength)
        if ring != nil || bangle != nil || bracelet != nil || chain != nil {
            MacInspectorCard(title: "Sizes") {
                if let ring { LabeledContent("Ring", value: ring) }
                if let bangle { LabeledContent("Bangle", value: bangle) }
                if let bracelet { LabeledContent("Bracelet", value: bracelet) }
                if let chain { LabeledContent("Chain", value: chain) }
            }
        }
    }

    @ViewBuilder
    private var invoicesSection: some View {
        if !recent.invoices.isEmpty {
            MacInspectorCard(title: "Recent Invoices", count: recent.invoiceCount) {
                ForEach(Array(recent.invoices.enumerated()), id: \.element.id) { pair in
                    let inv = pair.element
                    if pair.offset > 0 { Divider() }
                    MacCustomersMiniRow(title: inv.id, subtitle: ShopDate.say(inv.createdAt),
                                        amount: seesMoney ? invoiceSaleValue(inv) : nil, flag: seesMoney ? invoiceFlag(inv) : nil) {
                        open(CustomerKit.place("/invoices/", inv.id))
                    }
                }
                if recent.invoiceCount > recent.invoices.count {
                    Text("\(recent.invoiceCount) in all, in the customer's window.").font(.house(.caption)).foregroundStyle(.secondary)
                }
            }
        }
    }

    @ViewBuilder
    private var ordersSection: some View {
        if !recent.orders.isEmpty {
            MacInspectorCard(title: "Recent Orders", count: recent.orderCount) {
                ForEach(Array(recent.orders.enumerated()), id: \.element.id) { pair in
                    let o = pair.element
                    if pair.offset > 0 { Divider() }
                    MacCustomersMiniRow(title: o.id, subtitle: ShopDate.say(o.createdAt), amount: seesMoney ? o.grandTotal : nil, flag: nil) {
                        open(CustomerKit.place("/orders/", o.id))
                    }
                }
                if recent.orderCount > recent.orders.count {
                    Text("\(recent.orderCount) in all, in the customer's window.").font(.house(.caption)).foregroundStyle(.secondary)
                }
            }
        }
    }

    /// "PKR 5,000 due" on an invoice still owing; nothing for a settled one.
    private func invoiceFlag(_ inv: Invoice) -> String? {
        let line = balanceLine(inv.balanceDue)
        if inv.status == .refunded { return "Refunded" }
        return line.state == .due ? "\(Money.pkr(line.amount)) due" : nil
    }
}

/// A record in the inspector in one compact row: its number and date, its amount, a pill when it needs someone.
private struct MacCustomersMiniRow: View {
    let title: String
    let subtitle: String
    /// Nil for a person who sees no money: the record without its amount.
    let amount: Double?
    let flag: String?
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.house(.body)).monospacedDigit().lineLimit(1)
                    Text(subtitle.isEmpty ? " " : subtitle).font(.house(.caption)).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 3) {
                    if let amount { RowAmount(amount: amount) }
                    if let flag { Pill(flag, tone: .owed) }
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help("Open in a window")
    }
}

/// One customer as the iPhone's list sets them: monogram, name over number and sales, what they owe (or have spent) at the right.
struct MacCustomersListRow: View {
    let row: MacCustomersRow
    /// Staff see who the customer is, never what they owe or have spent.
    var seesMoney = true

    private var subtitle: String {
        var parts: [String] = []
        if !row.phone.isEmpty { parts.append(row.phone) }
        if row.sales > 0 {
            var sales = "\(row.sales) sale\(row.sales == 1 ? "" : "s")"
            let last = CustomerKit.monthYear(row.lastAt)
            if !last.isEmpty { sales += " \u{00B7} last \(last)" }
            parts.append(sales)
        }
        return parts.joined(separator: "  \u{00B7}  ")
    }

    var body: some View {
        HStack(alignment: .center, spacing: pt(12)) {
            Monogram(name: row.name, size: Monogram.Size.row)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.name).font(.house(.body)).lineLimit(1)
                if !subtitle.isEmpty {
                    Text(subtitle).font(.house(.callout)).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            trailing
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var trailing: some View {
        // The same two lines as an order's or a repair's: the sum over its small word.
        if seesMoney, row.owed >= 1 {
            VStack(alignment: .trailing, spacing: 1) {
                RowAmount(amount: row.owed, tone: Tone.owed.color)
                Text("Owed").font(.house(.caption2)).foregroundStyle(.secondary)
            }
        } else if seesMoney, row.spent > 0 {
            VStack(alignment: .trailing, spacing: 1) {
                RowAmount(amount: row.spent, lac: true)
                Text("Lifetime").font(.house(.caption2)).foregroundStyle(.secondary)
            }
        }
    }
}

// MARK: - New customer

/// New Customer…: the add form as a sheet over the table. Saving closes it and tells the place the new customer's id.
private struct MacCustomersNewSheet: View {
    let created: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            AddCustomer()
                .afterSaving { (id: String) in
                    dismiss()
                    created(id)
                }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }
                            .keyboardShortcut(.cancelAction)
                    }
                }
        }
        .frame(minWidth: 460, idealWidth: 480, minHeight: 460)
    }
}

/// A customer as a card (the place's Cards): who, how to reach them, how often they buy, and (an owner's) what they owe or
/// have spent.
struct MacCustomerCard: View {
    let row: MacCustomersRow
    /// Staff see who the customer is, never what they owe or have spent.
    var seesMoney = true

    var body: some View {
        let r = row
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                Monogram(name: r.name, size: Monogram.Size.row)
                VStack(alignment: .leading, spacing: 2) {
                    Text(r.name).font(.house(.headline)).lineLimit(1)
                    if !r.phone.isEmpty {
                        Text(r.phone).font(.house(.caption)).foregroundStyle(.secondary).monospacedDigit().lineLimit(1)
                    }
                }
                Spacer(minLength: 6)
                if seesMoney, r.owed >= 1 { Pill("Owes", tone: .owed) }
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(sales).font(.house(.caption)).foregroundStyle(.secondary).lineLimit(1)
                Spacer(minLength: 6)
                if seesMoney, r.owed >= 1 {
                    RowAmount(amount: r.owed, tone: Tone.owed.color)
                } else if seesMoney, r.spent > 0 {
                    Text("Lifetime").font(.house(.caption)).foregroundStyle(.secondary)
                    RowAmount(amount: r.spent, lac: true)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// "12 sales · last Oct 2026", "No sales yet", and the city where it is known.
    private var sales: String {
        var parts: [String] = []
        if row.sales > 0 {
            var said = "\(row.sales) sale\(row.sales == 1 ? "" : "s")"
            let last = CustomerKit.monthYear(row.lastAt)
            if !last.isEmpty { said += " \u{00B7} last \(last)" }
            parts.append(said)
        } else {
            parts.append("No sales yet")
        }
        if !row.city.isEmpty { parts.append(row.city) }
        return parts.joined(separator: " \u{00B7} ")
    }
}
#endif
