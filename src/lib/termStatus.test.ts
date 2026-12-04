import { describe, it, expect } from "vitest";
import type { ExtractedTerm, LedgerMessage } from "./ilmu";
import { settleStatus, settleWithDictionary, amountFromQuote, isDecisionQuote, decisionNamesOtherPrice } from "./termStatus";

/** The chat from the 1 Dec field test: a client offer, then the creator's yes. */
const thread: LedgerMessage[] = [
  { index: 0, sender: "client", body: "OK can lah, RM500 for 1 XHS video, due Fri 5 Dec" },
  { index: 1, sender: "creator", body: "ok deal" },
];

const byIndex = new Map(thread.map((m) => [m.index, m]));

function fee(overrides: Partial<ExtractedTerm> = {}): ExtractedTerm {
  return {
    kind: "fee",
    description: "RM500 for 1 XHS video",
    quote: "RM500 for 1 XHS video",
    status: "agreed",
    amount: 500,
    sourceMessageIndex: 0,
    decidedInMessageIndex: 1,
    decisionQuote: "ok deal",
    ...overrides,
  };
}

describe("settleStatus", () => {
  it("the 1 Dec case: a decision pointing at the offer message itself gives proposed", () => {
    const t = settleStatus(fee({ decidedInMessageIndex: 0, decisionQuote: "OK can lah" }), byIndex);
    expect(t.status).toBe("proposed");
    expect(t.decidedInMessageIndex).toBeNull();
    expect(t.decisionQuote).toBeNull();
  });

  it("the 1 Dec case: the creator's 'ok deal' in message 1 gives agreed", () => {
    const t = settleStatus(fee(), byIndex);
    expect(t.status).toBe("agreed");
    expect(t.decidedInMessageIndex).toBe(1);
    expect(t.decisionQuote).toBe("ok deal");
  });

  it("a yes from the same side as the offer gives proposed", () => {
    const sameSide = new Map<number, LedgerMessage>([
      [0, { index: 0, sender: "client", body: "RM500 for 1 XHS video" }],
      [1, { index: 1, sender: "client", body: "ok deal" }],
    ]);
    const t = settleStatus(fee(), sameSide);
    expect(t.status).toBe("proposed");
  });

  it("a decision quote not found in the cited message gives proposed", () => {
    const t = settleStatus(fee({ decisionQuote: "sure can" }), byIndex);
    expect(t.status).toBe("proposed");
  });

  it("a decision message not in the map gives proposed", () => {
    const t = settleStatus(fee({ decidedInMessageIndex: 5 }), byIndex);
    expect(t.status).toBe("proposed");
  });

  it("a valid later no from the other side keeps rejected", () => {
    const t = settleStatus(
      fee({ status: "rejected", decidedInMessageIndex: 1, decisionQuote: "deal" }),
      byIndex
    );
    expect(t.status).toBe("rejected");
  });

  it("an old-format agreed term becomes proposed; a proposed one stays proposed", () => {
    const old = { ...fee(), decidedInMessageIndex: undefined, decisionQuote: undefined };
    expect(settleStatus({ ...old, status: "agreed" }, byIndex).status).toBe("proposed");
    expect(settleStatus({ ...old, status: "proposed" }, byIndex).status).toBe("proposed");
  });

  it("clears the decision fields of a proposed term", () => {
    const t = settleStatus(
      fee({ status: "proposed", decidedInMessageIndex: 1, decisionQuote: "ok deal" }),
      byIndex
    );
    expect(t.decidedInMessageIndex).toBeNull();
    expect(t.decisionQuote).toBeNull();
  });

  it("never changes the other fields", () => {
    const t = settleStatus(fee(), byIndex);
    expect(t.kind).toBe("fee");
    expect(t.description).toBe("RM500 for 1 XHS video");
    expect(t.quote).toBe("RM500 for 1 XHS video");
    expect(t.amount).toBe(500);
    expect(t.sourceMessageIndex).toBe(0);
  });

  it("a question as the decision quote gives proposed, even from the other side", () => {
    // measured: "大概会拍到什么时间呢" was cited as proof a term was agreed
    const askBack = new Map<number, LedgerMessage>([
      [0, { index: 0, sender: "client", body: "OK can lah, RM500 for 1 XHS video" }],
      [1, { index: 1, sender: "creator", body: "大概会拍到什么时间呢" }],
    ]);
    const t = settleStatus(fee({ decisionQuote: "大概会拍到什么时间呢" }), askBack);
    expect(t.status).toBe("proposed");
    expect(t.decidedInMessageIndex).toBeNull();
    expect(t.decisionQuote).toBeNull();
  });

  it("ask, price, confirm: a same-side decision with the other side in between agrees", () => {
    // measured: the client asks [0], the creator prices [1], the client approves [2]
    const photos = new Map<number, LedgerMessage>([
      [0, { index: 0, sender: "client", body: "can you also shoot 10 extra photos?" }],
      [1, { index: 1, sender: "creator", body: "photos extra RM300" }],
      [2, { index: 2, sender: "client", body: "noted, RM300 for 10 photos approved" }],
    ]);
    const t = settleStatus(
      {
        kind: "deliverable",
        description: "10 extra photos",
        quote: "can you also shoot 10 extra photos?",
        status: "agreed",
        amount: null,
        sourceMessageIndex: 0,
        decidedInMessageIndex: 2,
        decisionQuote: "noted, RM300 for 10 photos approved",
      },
      photos
    );
    expect(t.status).toBe("agreed");
    expect(t.decidedInMessageIndex).toBe(2);
    expect(t.decisionQuote).toBe("noted, RM300 for 10 photos approved");
  });

  it("the same ask-price-confirm without the other side in between stays proposed", () => {
    const photos = new Map<number, LedgerMessage>([
      [0, { index: 0, sender: "client", body: "can you also shoot 10 extra photos?" }],
      [1, { index: 1, sender: "client", body: "noted, RM300 for 10 photos approved" }],
    ]);
    const t = settleStatus(
      {
        kind: "deliverable",
        description: "10 extra photos",
        quote: "can you also shoot 10 extra photos?",
        status: "agreed",
        amount: null,
        sourceMessageIndex: 0,
        decidedInMessageIndex: 1,
        decisionQuote: "noted, RM300 for 10 photos approved",
      },
      photos
    );
    expect(t.status).toBe("proposed");
  });

  it("a same-side decision 20+ messages later is not proof (a '可以的' answering something else)", () => {
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "can you also shoot 10 extra photos?" },
      { index: 1, sender: "creator", body: "photos extra RM300" },
    ];
    // 22 messages of other talk, the other side speaking several times
    for (let i = 2; i < 25; i++) {
      msgs.push({ index: i, sender: i % 2 === 0 ? "creator" : "client", body: `message ${i}` });
    }
    msgs.push({ index: 25, sender: "client", body: "可以的" });
    const t = settleStatus(
      {
        kind: "deliverable",
        description: "10 extra photos",
        quote: "can you also shoot 10 extra photos?",
        status: "agreed",
        amount: null,
        sourceMessageIndex: 0,
        decidedInMessageIndex: 25,
        decisionQuote: "可以的",
      },
      new Map(msgs.map((m) => [m.index, m]))
    );
    expect(t.status).toBe("proposed");
  });
});

describe("isDecisionQuote", () => {
  it("a plain yes passes", () => {
    expect(isDecisionQuote("ok can")).toBe(true);
    expect(isDecisionQuote("deal!")).toBe(true);
    expect(isDecisionQuote("好的")).toBe(true);
  });

  it("a thumbs-up emoji alone passes", () => {
    expect(isDecisionQuote("👍")).toBe(true);
  });

  it("a masked placeholder alone fails", () => {
    expect(isDecisionQuote("[PHONE]")).toBe(false);
  });

  it("filler never decides", () => {
    for (const q of ["haha", "got it", "let me check my calendar first", "hmm", "收到", "等等"]) {
      expect(isDecisionQuote(q)).toBe(false);
    }
  });

  it("a question decides only when the text before it says yes or no", () => {
    expect(isDecisionQuote("sure. payment by 20 Dec fine?")).toBe(true);
    expect(isDecisionQuote("Friday or Saturday?")).toBe(false);
    expect(isDecisionQuote("大概会拍到什么时间呢")).toBe(false);
    expect(isDecisionQuote("boleh?")).toBe(false);
  });
});

describe("settleWithDictionary", () => {
  const proposed = (sourceMessageIndex: number, kind: "fee" | "deadline" = "fee"): ExtractedTerm => ({
    kind,
    description: "RM350 for the collab",
    quote: "RM350",
    status: "proposed",
    amount: 350,
    sourceMessageIndex,
    decidedInMessageIndex: null,
    decisionQuote: null,
  });

  const thread = (msgs: [sender: LedgerMessage["sender"], body: string][]): Map<number, LedgerMessage> =>
    new Map(msgs.map(([sender, body], i) => [i, { index: i, sender, body }]));

  it("a plain 'ok can' right after the offer still agrees", () => {
    const terms = settleWithDictionary(
      [proposed(0)],
      thread([
        ["client", "We can offer RM350 for the collab"],
        ["creator", "ok can"],
      ])
    );
    expect(terms[0].status).toBe("agreed");
    expect(terms[0].decidedInMessageIndex).toBe(1);
    expect(terms[0].decisionQuote).toBe("ok can");
  });

  it("a later unrelated 'ok can' does not agree an earlier fee", () => {
    // the creator (proposer of her own offer at 1) messages again at 3, so the
    // reply window closed before the client's "ok can" at 4
    const terms = settleWithDictionary(
      [proposed(1)],
      thread([
        ["client", "Can you do it for RM350?"],
        ["creator", "RM350 for the collab"],
        ["creator", "Also here is the moodboard"],
        ["client", "ok can"],
      ])
    );
    expect(terms[0].status).toBe("proposed");
  });

  it("a consent after the proposer spoke again does not count", () => {
    const terms = settleWithDictionary(
      [proposed(0)],
      thread([
        ["client", "RM350 for the collab ok?"],
        ["creator", "I'll think about it"],
        ["client", "Any update?"],
        ["creator", "ok can"],
      ])
    );
    expect(terms[0].status).toBe("proposed");
  });

  it("a question is never a decision", () => {
    for (const body of ["可以吗？", "可以吗?", "ok can? can or not", "这个价格行吗", "how about this one呢"]) {
      const terms = settleWithDictionary(
        [proposed(0)],
        thread([
          ["client", "RM350 for the collab"],
          ["creator", body],
        ])
      );
      expect(terms[0].status).toBe("proposed");
    }
  });

  it("'不行' rejects the offer", () => {
    const terms = settleWithDictionary(
      [proposed(0)],
      thread([
        ["client", "RM350 for the collab"],
        ["creator", "不行"],
      ])
    );
    expect(terms[0].status).toBe("rejected");
    expect(terms[0].decidedInMessageIndex).toBe(1);
  });

  it("'不可以' and 'cannot' reject too", () => {
    for (const body of ["不可以", "cannot do that price", "not ok"]) {
      const terms = settleWithDictionary(
        [proposed(0)],
        thread([
          ["client", "RM350 for the collab"],
          ["creator", body],
        ])
      );
      expect(terms[0].status).toBe("rejected");
    }
  });

  it("'not sure' does not agree (negation cancels the consent)", () => {
    const terms = settleWithDictionary(
      [proposed(0)],
      thread([
        ["client", "RM350 for the collab"],
        ["creator", "not sure, ok can"],
      ])
    );
    expect(terms[0].status).toBe("proposed");
  });

  it("'不确定' and 'no deal' cancel a consent", () => {
    for (const body of ["不确定, 可以", "no deal, okay"]) {
      const terms = settleWithDictionary(
        [proposed(0)],
        thread([
          ["client", "RM350 for the collab"],
          ["creator", body],
        ])
      );
      expect(terms[0].status).toBe("proposed");
    }
  });

  it("weak phrases no longer settle anything (收到, bare 行, deal, sure, confirm)", () => {
    for (const body of ["收到", "行", "deal", "sure", "confirm", "confirmed"]) {
      const terms = settleWithDictionary(
        [proposed(0)],
        thread([
          ["client", "RM350 for the collab"],
          ["creator", body],
        ])
      );
      expect(terms[0].status).toBe("proposed");
    }
  });

  it("clear consents still work: 可以的, 好的, can lah, okay, okie, 没问题", () => {
    for (const body of ["可以的", "好的", "好的好的", "好滴", "没问题", "好呀", "好哦", "can lah", "can la", "can one", "okay", "okie", "ok ok"]) {
      const terms = settleWithDictionary(
        [proposed(0)],
        thread([
          ["client", "RM350 for the collab"],
          ["creator", body],
        ])
      );
      expect(terms[0].status).toBe("agreed");
    }
  });

  it("可以 agrees only when the message is not a question", () => {
    const agree = settleWithDictionary(
      [proposed(0)],
      thread([
        ["client", "RM350 for the collab"],
        ["creator", "可以"],
      ])
    );
    expect(agree[0].status).toBe("agreed");
    const ask = settleWithDictionary(
      [proposed(0)],
      thread([
        ["client", "RM350 for the collab"],
        ["creator", "可以吗"],
      ])
    );
    expect(ask[0].status).toBe("proposed");
  });

  it("a newer fee offer stops the older one being agreed", () => {
    const terms = settleWithDictionary(
      [proposed(0), { ...proposed(2), amount: 380, description: "RM380 for the collab", quote: "RM380" }],
      thread([
        ["client", "RM350 for the collab"],
        ["creator", "ok can"],
        ["client", "Actually RM380 final"],
        ["creator", "好的"],
      ])
    );
    expect(terms[0].status).toBe("proposed"); // superseded: never upgraded
    expect(terms[1].status).toBe("agreed"); // the current offer, directly agreed
  });

  it("a newer deadline of the same thing stops the older one being agreed", () => {
    // measured case: the old onsite date "25 Nov 11am (TBC)" must not turn
    // agreed next to the agreed 27th
    const terms = settleWithDictionary(
      [
        { ...proposed(0, "deadline"), description: "onsite on 25 Nov 11am", quote: "25 Nov" },
        { ...proposed(2, "deadline"), description: "onsite on 27 Nov", quote: "27 Nov" },
      ],
      thread([
        ["client", "onsite on 25 Nov 11am (TBC) ok?"],
        ["creator", "ok can"],
        ["client", "onsite on 27 Nov instead"],
        ["creator", "好的"],
      ])
    );
    expect(terms[0].status).toBe("proposed"); // superseded by the 27th
    expect(terms[1].status).toBe("agreed");
  });

  it("different deadlines do not block each other in the superseded rule", () => {
    // a draft deadline plus a posting date: the newer offer of one must not
    // stop the dictionary settling the other
    const terms = settleWithDictionary(
      [
        { ...proposed(0, "deadline"), description: "draft due 20 Dec", quote: "draft" },
        { ...proposed(2, "deadline"), description: "post by 27 Dec", quote: "post" },
      ],
      thread([
        ["client", "draft due 20 Dec ok?"],
        ["creator", "okay"],
        ["client", "and post by 27 Dec ya"],
        ["creator", "好的"],
      ])
    );
    expect(terms[0].status).toBe("agreed"); // draft deadline, directly agreed
    expect(terms[1].status).toBe("agreed"); // posting date, directly agreed
  });

  it("an undecided term with an agreed or rejected status passes through", () => {
    const terms = settleWithDictionary(
      [fee()],
      thread([
        ["client", "RM500 for 1 XHS video, due Fri 5 Dec"],
        ["creator", "ok deal"],
      ])
    );
    expect(terms[0].status).toBe("agreed"); // untouched, evidence chain already settled it
  });

  describe("ask-price-confirm", () => {
    /** The case06 shape: client asks, creator prices, client's reply confirms. */
    const ask = (): ExtractedTerm => ({
      kind: "deliverable",
      description: "10 extra photos",
      quote: "can you also shoot 10 extra photos?",
      status: "proposed",
      amount: null,
      sourceMessageIndex: 0,
      decidedInMessageIndex: null,
      decisionQuote: null,
    });

    it("the case06 shape agrees at the proposer's confirm", () => {
      const terms = settleWithDictionary(
        [ask()],
        thread([
          ["client", "can you also shoot 10 extra photos?"],
          ["creator", "photos extra RM300"],
          ["client", "noted, RM300 for 10 photos approved"],
        ])
      );
      expect(terms[0].status).toBe("agreed");
      expect(terms[0].decidedInMessageIndex).toBe(2);
      expect(terms[0].decisionQuote).toBe("approved");
    });

    it("a fee is never settled by the rule (a counter-price is a new fee line)", () => {
      // "1 reel RM300?" -> "RM500" -> "ok can": the RM300 must not turn agreed
      const terms = settleWithDictionary(
        [proposed(0)],
        thread([
          ["creator", "1 reel RM300?"],
          ["client", "RM500"],
          ["creator", "ok can"],
        ])
      );
      expect(terms[0].status).toBe("proposed");
    });

    it("a confirm at sourceMessageIndex + 5 does not count", () => {
      const terms = settleWithDictionary(
        [ask()],
        new Map<number, LedgerMessage>([
          [0, { index: 0, sender: "client", body: "can you also shoot 10 extra photos?" }],
          [1, { index: 1, sender: "creator", body: "photos extra RM300" }],
          [5, { index: 5, sender: "client", body: "noted, RM300 for 10 photos approved" }],
        ])
      );
      expect(terms[0].status).toBe("proposed");
    });

    it("a question confirm does not count", () => {
      const terms = settleWithDictionary(
        [ask()],
        thread([
          ["client", "can you also shoot 10 extra photos?"],
          ["creator", "photos extra RM300"],
          ["client", "RM300 approved?"],
        ])
      );
      expect(terms[0].status).toBe("proposed");
    });

    it("'not approved' does not count (negation)", () => {
      const terms = settleWithDictionary(
        [ask()],
        thread([
          ["client", "can you also shoot 10 extra photos?"],
          ["creator", "photos extra RM300"],
          ["client", "not approved"],
        ])
      );
      expect(terms[0].status).toBe("proposed");
    });

    it("a reject in the creator's reply never lets the rule agree the ask", () => {
      // "cannot, RM300 extra" holds a reject phrase, so it is a direct reject
      // (see the 不可以/cannot tests above) and the price in the same reply,
      // with a confirm after, must never turn the ask agreed
      const terms = settleWithDictionary(
        [ask()],
        thread([
          ["client", "can you also shoot 10 extra photos?"],
          ["creator", "cannot, RM300 extra"],
          ["client", "noted, RM300 for 10 photos approved"],
        ])
      );
      expect(terms[0].status).toBe("rejected");
      expect(terms[0].decidedInMessageIndex).toBe(1);
    });
  });
});

describe("decisionNamesOtherPrice", () => {
  it("a yes naming another price does not agree the fee's amount", () => {
    // measured (case10 run 2): RM1,500 agreed with the decision quote "ok can 1.3k"
    expect(decisionNamesOtherPrice(1500, "ok can 1.3k")).toBe(true);
  });

  it("the fee's own price is not another price", () => {
    expect(decisionNamesOtherPrice(1300, "ok can 1.3k")).toBe(false);
  });

  it("a quote naming the fee's amount among others is not another price", () => {
    expect(decisionNamesOtherPrice(400, "ok can, RM400 deal")).toBe(false);
  });

  it("a quote with no price is never another price", () => {
    expect(decisionNamesOtherPrice(450, "ok can")).toBe(false);
  });

  it("a sum that includes the fee's amount is not another price", () => {
    expect(decisionNamesOtherPrice(600, "RM450 + RM150 = RM600 ok")).toBe(false);
  });
});

describe("amountFromQuote", () => {
  it("keeps the amount when it appears as a number in the quote", () => {
    expect(amountFromQuote(380, "RM380 for the collab")).toBe(380);
    expect(amountFromQuote(380, "the fee is rm 380")).toBe(380);
    expect(amountFromQuote(380.5, "RM380.50")).toBe(380.5);
  });

  it("keeps the amount when the quote names the bare number without RM (rojak)", () => {
    // measured on the real chats: the model quoted "380能吗？" and
    // "如果能抬到400的话 可以的" with amounts 380 and 400
    expect(amountFromQuote(380, "380能吗？")).toBe(380);
    expect(amountFromQuote(400, "如果能抬到400的话 可以的")).toBe(400);
    expect(amountFromQuote(380, "400 too difficult, can do 380")).toBe(380);
    expect(amountFromQuote(350, "包交通吗350")).toBe(350);
  });

  it("a bare number that is part of a longer number does not count", () => {
    expect(amountFromQuote(38, "380能吗？")).toBeNull();
    expect(amountFromQuote(380, "1,380")).not.toBe(380);
    expect(amountFromQuote(380, "1380 ok?")).not.toBe(380);
  });

  it("a letter before the number counts (the RM prefix is not a boundary)", () => {
    // regression: the bare-number check must let "RM380" name 380 even when
    // the quote holds another RM amount, or the fee is cleared
    expect(amountFromQuote(380, "RM380 now and RM100 later")).toBe(380);
    expect(amountFromQuote(380, "rm380 or rm400?")).toBe(380);
  });

  it("reads thousands separators and k spellings", () => {
    expect(amountFromQuote(null, "RM1,200")).toBe(1200);
    expect(amountFromQuote(null, "RM1.2k")).toBe(1200);
    expect(amountFromQuote(null, "1.2k")).toBe(1200);
    expect(amountFromQuote(null, "RM 2k")).toBe(2000);
  });

  it("the bare-number check accepts the same rojak spellings for the model's amount", () => {
    expect(amountFromQuote(1200, "we pay RM1,200 ok?")).toBe(1200);
    expect(amountFromQuote(1200, "1.2k enough?")).toBe(1200);
    expect(amountFromQuote(2000, "RM 2k final")).toBe(2000);
  });

  it("takes the single RM amount from the quote when the amount is absent", () => {
    expect(amountFromQuote(300, "RM380 for the collab")).toBe(380);
    expect(amountFromQuote(null, "fee of RM420")).toBe(420);
  });

  it("a quote with no amount leaves it unset", () => {
    expect(amountFromQuote(350, "the collab fee")).toBeNull();
  });

  it("a quote with more than one RM amount leaves it unset", () => {
    expect(amountFromQuote(350, "RM250 now and RM100 later")).toBeNull();
  });

  it("a percent right after the model's amount is a rate, never a fee", () => {
    // measured: "10% commission on sales" became a fee of 10
    expect(amountFromQuote(10, "10% commission on sales")).toBeNull();
    expect(amountFromQuote(10, "10 % commission on sales")).toBeNull();
    expect(amountFromQuote(10, "10 percent commission")).toBeNull();
    expect(amountFromQuote(10, "RM10 % commission")).toBeNull();
  });

  it("a mixed amount keeps the money part, not the commission percent", () => {
    expect(amountFromQuote(500, "RM500 + 10% commission")).toBe(500);
    expect(amountFromQuote(500, "RM500 plus 10% commission on sales")).toBe(500);
  });

  it("a price written without RM: the single standalone price number counts", () => {
    // measured: "can do 1,500 for 2 videos" — no RM, no k-form, so the amount was null
    expect(amountFromQuote(null, "can do 1,500 for 2 videos")).toBe(1500);
    expect(amountFromQuote(null, "can do 1,500")).toBe(1500);
    expect(amountFromQuote(1500, "can do 1500 ok?")).toBe(1500);
  });

  it("two or more standalone price numbers leave it unset", () => {
    expect(amountFromQuote(null, "1,500 or 1,800")).toBeNull();
  });

  it("dates, times, years and counts are not prices", () => {
    expect(amountFromQuote(null, "post by 12 Dec 2026")).toBeNull();
    expect(amountFromQuote(null, "30 days after posting")).toBeNull();
    expect(amountFromQuote(null, "meet at 10:30")).toBeNull();
    expect(amountFromQuote(null, "meet on 25/12")).toBeNull();
    expect(amountFromQuote(null, "meet on 25-12-2026")).toBeNull();
    expect(amountFromQuote(null, "since 2020")).toBeNull();
  });

  it("a budget written without RM counts as the amount", () => {
    expect(amountFromQuote(null, "budget 800 for 3 posts")).toBe(800);
  });
});
