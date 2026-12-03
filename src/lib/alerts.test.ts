import { describe, it, expect } from "vitest";
import { computeOpenAlerts, hideAlerts, alertsForRows, countAlertsPerDeal, type TermRow, type OpenAlert } from "./alerts";

const term = (over: Partial<TermRow>): TermRow => ({
  id: "t-1",
  deal_id: "d-1",
  kind: "deliverable",
  description: "1 TikTok video",
  status: "proposed",
  amount: null,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  messages: { sender: "client", sent_at: "2026-12-01T10:00:00Z" },
  ...over,
});

const agreed = (over: Partial<TermRow>): TermRow =>
  term({
    status: "agreed",
    messages: { sender: "client", sent_at: "2026-11-01T10:00:00Z" },
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-01T10:00:00Z",
    ...over,
  });

const card = [{ item: "TikTok video", amount: 300 }];

describe("computeOpenAlerts", () => {
  it("a proposed client deliverable becomes an alert priced by the rate card", () => {
    const alerts = computeOpenAlerts(
      [term({ kind: "deliverable", description: "1 TikTok video", amount: 300 })],
      [],
      card
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0].flag).toBe("new_deliverable");
    expect(alerts[0].amount).toBe(300);
  });

  it("a fee change flags with the current agreed fee as previous", () => {
    const alerts = computeOpenAlerts(
      [term({ kind: "fee", description: "RM400 for the collab", amount: 400 })],
      [{ id: "l-1", kind: "fee", description: "RM350 for the collab", status: "agreed", amount: 350 }],
      []
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0].flag).toBe("fee_change");
    expect(alerts[0].previous).toEqual({ description: "RM350 for the collab", amount: 350 });
  });

  it("a new fee with nothing agreed yet does not flag", () => {
    const alerts = computeOpenAlerts(
      [term({ kind: "fee", description: "RM350 for the collab", amount: 350 })],
      [],
      []
    );
    expect(alerts).toHaveLength(0);
  });

  it("a deadline ask flags only against the agreed row of the same thing", () => {
    const alerts = computeOpenAlerts(
      [term({ kind: "deadline", description: "post by 20 Dec" })],
      [{ id: "l-1", kind: "deadline", description: "post by 12 Dec", status: "agreed", amount: null }],
      []
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0].flag).toBe("deadline_change");
    expect(alerts[0].previous).toEqual({ description: "post by 12 Dec", amount: null });
  });

  it("a deadline ask for a different thing than the agreed deadline gives no deadline_change", () => {
    // the agreed posting date does not make a draft-deadline ask a change
    const alerts = computeOpenAlerts(
      [term({ kind: "deadline", description: "draft due 20 Dec" })],
      [{ id: "l-1", kind: "deadline", description: "post by 12 Dec", status: "agreed", amount: null }],
      []
    );
    expect(alerts).toHaveLength(0);
  });

  it("no agreed row of the same thing means no payment_change", () => {
    const alerts = computeOpenAlerts(
      [term({ kind: "payment_date", description: "payment on 15 Jan" })],
      [],
      []
    );
    expect(alerts).toHaveLength(0);
  });

  it("a payment ask of the same thing flags", () => {
    const alerts = computeOpenAlerts(
      [term({ kind: "payment_date", description: "payment on 27 Dec" })],
      [{ id: "l-1", kind: "payment_date", description: "payment on 20 Dec", status: "agreed", amount: null }],
      []
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0].flag).toBe("payment_change");
  });

  it("a proposal she sent herself gives no alert (creator-sent source message)", () => {
    // every extracted term has updated_by "ai"; her own ask in a synced chat
    // is a record, not an alert — the SOURCE MESSAGE sender decides
    const alerts = computeOpenAlerts(
      [term({ kind: "deliverable", description: "1 TikTok video", messages: { sender: "creator", sent_at: "2026-12-01T10:00:00Z" } })],
      [],
      card
    );
    expect(alerts).toHaveLength(0);
  });

  it("agreed and rejected terms never alert", () => {
    const alerts = computeOpenAlerts(
      [
        term({ status: "agreed", description: "1 TikTok video" }),
        term({ status: "rejected", description: "raw files" }),
      ],
      [],
      card
    );
    expect(alerts).toHaveLength(0);
  });

  it("an unmatched rate-card ask keeps the term's own amount, or null", () => {
    const alerts = computeOpenAlerts(
      [term({ kind: "deliverable", description: "1 mystery video", amount: 250 })],
      [],
      [] // no rate card at all
    );
    expect(alerts[0].amount).toBe(250);
    const noAmount = computeOpenAlerts([term({ kind: "deliverable", description: "1 mystery video" })], [], []);
    expect(noAmount[0].amount).toBeNull();
  });
});

describe("hideAlerts", () => {
  const alert: OpenAlert = { termId: "t-1", flag: "new_deliverable", description: "1 TikTok video", amount: 300, previous: null };

  const run = (over: Partial<Parameters<typeof hideAlerts>[1]>) =>
    hideAlerts([alert], {
      termStatuses: new Map([["t-1", "proposed"]]),
      termEdits: new Map([["t-1", false]]),
      termCreatedAt: new Map([["t-1", Date.parse("2026-12-01T10:00:00Z")]]),
      outcomes: [],
      ...over,
    });

  it("stays visible while the term is open and nothing else happened", () => {
    expect(run({})).toHaveLength(1);
  });

  it("hides once the term is agreed or rejected", () => {
    for (const status of ["agreed", "rejected"]) {
      expect(run({ termStatuses: new Map([["t-1", status]]) })).toHaveLength(0);
    }
  });

  it("hides once she edited the term", () => {
    expect(run({ termEdits: new Map([["t-1", true]]) })).toHaveLength(0);
  });

  it("hides once an outcome of the same flag kind was logged after the term was created", () => {
    expect(
      run({ outcomes: [{ flag_kind: "new_deliverable", created_at: "2026-12-02T10:00:00Z" }] })
    ).toHaveLength(0);
  });

  it("an outcome logged BEFORE the term was created does not hide it", () => {
    expect(
      run({ outcomes: [{ flag_kind: "new_deliverable", created_at: "2026-11-30T10:00:00Z" }] })
    ).toHaveLength(1);
  });

  it("an outcome of a different flag kind does not hide it", () => {
    expect(
      run({ outcomes: [{ flag_kind: "fee_change", created_at: "2026-12-02T10:00:00Z" }] })
    ).toHaveLength(1);
  });
});

describe("alertsForRows / countAlertsPerDeal (banner and badge agree)", () => {
  it("the badge count equals the deal page's alert count", () => {
    const rows = [
      agreed({ id: "t-fee", kind: "fee", description: "RM350 for the collab", amount: 350 }),
      term({ id: "t-ask", kind: "deliverable", description: "1 TikTok video", amount: 300 }),
      term({ id: "t-ask2", kind: "revisions", description: "2 rounds of revision" }),
    ];
    const cards = [{ deal_id: "d-1", item: "TikTok video", amount: "300" }];
    const outcomes: { deal_id: string; flag_kind: string; created_at: string }[] = [];
    const banner = alertsForRows(rows, card, []);
    const badge = countAlertsPerDeal(rows, cards, outcomes);
    expect(badge["d-1"]).toBe(banner.length);
    expect(banner.map((a) => a.flag).sort()).toEqual(["extra_revisions", "new_deliverable"]);
  });

  it("an alert hidden by an outcome is hidden in the badge count too", () => {
    const rows = [
      agreed({ id: "t-fee", kind: "fee", description: "RM350 for the collab", amount: 350 }),
      term({ id: "t-ask", kind: "deliverable", description: "1 TikTok video", amount: 300 }),
    ];
    const outcomes = [
      { deal_id: "d-1", flag_kind: "new_deliverable", created_at: "2026-12-02T10:00:00Z" },
    ];
    expect(alertsForRows(rows, card, outcomes)).toHaveLength(0);
    expect(countAlertsPerDeal(rows, [{ deal_id: "d-1", item: "TikTok video", amount: "300" }], outcomes)).toEqual({ "d-1": 0 });
  });

  it("a deal whose asks are all settled counts 0", () => {
    const rows = [agreed({ id: "t-fee", kind: "fee", description: "RM350 for the collab", amount: 350 })];
    expect(countAlertsPerDeal(rows, [], [])).toEqual({ "d-1": 0 });
  });

  it("two deals count independently", () => {
    const rows = [
      term({ id: "t-a", deal_id: "d-1", kind: "deliverable", description: "1 TikTok video", amount: 300 }),
      term({ id: "t-b", deal_id: "d-2", kind: "deliverable", description: "1 Douyin video" }),
    ];
    const counts = countAlertsPerDeal(
      rows,
      [
        { deal_id: "d-1", item: "TikTok video", amount: 300 },
        { deal_id: "d-2", item: "Douyin video", amount: 250 },
      ],
      []
    );
    expect(counts).toEqual({ "d-1": 1, "d-2": 1 });
  });
});
