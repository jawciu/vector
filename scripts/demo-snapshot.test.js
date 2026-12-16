/**
 * The restore-state diff. Fixtures rather than a database: the interesting
 * behaviour is entirely in what the planner decides to touch, and what it
 * refuses to touch because the snapshot cannot tell it.
 */
import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import { planRestoreState } from "./demo-snapshot.js";

const CREATED = "2026-09-04T09:00:00.000Z";
const OB_KEY = `RAY|${CREATED}`;

/** A live Prisma row set, shaped the way fetchCompanies() returns it. */
function live(overrides = {}) {
  const {
    taskStatuses = { 1: "Blocked", 2: "Not started" },
    extraTasks = [],
    comments = [],
    drafts = [],
    obStatus = "Active",
    dependencies = {},
  } = overrides;
  const phase = { id: 10, name: "Kickoff", sortOrder: 0, isComplete: false, targetDate: null };
  const tasks = [1, 2].map((n) => ({
    id: 100 + n,
    number: n,
    title: `Task ${n}`,
    status: taskStatuses[n],
    due: "2026-09-20",
    priority: "high",
    description: "",
    notes: "",
    sortOrder: n,
    owner: "",
    ownerId: null,
    ownerUser: null,
    assigneeContactId: null,
    assigneeContact: null,
    members: [],
    previousStatus: null,
    blockedByTaskId: dependencies[n]?.find((d) => d.blockedByTask)?.blockedByTask.id ?? null,
    blockedByTask: null,
    dependencies: dependencies[n] ?? [],
    phase: { name: "Kickoff" },
    comments: comments.filter((c) => c.taskNumber === n),
  }));
  return [{
    prefix: "RAY",
    onboardings: [{
      id: 63,
      createdAt: new Date(CREATED),
      updatedAt: new Date("2026-09-11T09:00:00.000Z"),
      status: obStatus,
      owner: "Maya Lindqvist",
      ownerId: 8,
      ownerUser: { email: "demo@vector.test" },
      targetGoLive: new Date("2026-11-20T09:00:00.000Z"),
      phases: [phase],
      contacts: [{ id: 5, name: "Ada", email: "ada@raycast.com", role: "Head of Data", lastSeenPortalAt: null, bouncedAt: null }],
      magicLinks: [],
      files: [],
      activities: [],
      pendingChanges: drafts,
      tasks: [...tasks, ...extraTasks],
    }],
  }];
}

/** The matching snapshot: task 1 Blocked, task 2 Not started. */
function snapshot(extra = {}) {
  return {
    companies: [{
      prefix: "RAY",
      onboardings: [{
        key: OB_KEY,
        createdAt: CREATED,
        updatedAt: "2026-09-11T09:00:00.000Z",
        status: "Active",
        owner: "Maya Lindqvist",
        targetGoLive: "2026-11-20T09:00:00.000Z",
        phases: [{ name: "Kickoff", sortOrder: 0, isComplete: false, targetDate: null }],
        contacts: [{ name: "Ada", email: "ada@raycast.com", role: "Head of Data" }],
        tasks: [1, 2].map((n) => ({
          key: `RAY-${n}`,
          number: n,
          title: `Task ${n}`,
          status: n === 1 ? "Blocked" : "Not started",
          due: "2026-09-20",
          priority: "high",
          description: "",
          notes: "",
          sortOrder: n,
          owner: null,
          blockedByNumber: null,
        })),
        ...extra,
      }],
    }],
  };
}

const kinds = (plan) => plan.ops.map((o) => `${o.table}:${o.verb}`);

describe("restore-state diff", () => {
  it("recognises captured magic links in both snapshot formats", () => {
    const token = "fixture-portal-link";
    const tokenSha256 = createHash("sha256").update(token).digest("hex");
    const companies = live();
    companies[0].onboardings[0].magicLinks = [{ id: 1, token }];
    for (const row of [{ tokenSha256 }, { token }]) {
      expect(planRestoreState(snapshot({ magicLinks: [row] }), companies).ops).toEqual([]);
    }
    expect(kinds(planRestoreState(snapshot({ magicLinks: [] }), companies))).toEqual(["MagicLink:delete"]);
  });

  it("does nothing when the board already matches", () => {
    const plan = planRestoreState(snapshot(), live());
    expect(plan.ops).toEqual([]);
  });

  it("puts a task a visitor ticked back to its seeded status", () => {
    const plan = planRestoreState(snapshot(), live({ taskStatuses: { 1: "Done", 2: "Not started" } }));
    expect(kinds(plan)).toEqual(["Task:reset"]);
    expect(plan.ops[0].label).toBe("RAY-1 status Done → Blocked");
  });

  it("deletes a task the snapshot has never heard of", () => {
    const extra = { ...live().at(0).onboardings[0].tasks[0], id: 999, number: 39, title: "Visitor task", comments: [] };
    const plan = planRestoreState(snapshot(), live({ extraTasks: [extra] }));
    expect(kinds(plan)).toEqual(["Task:delete"]);
    expect(plan.ops[0].label).toContain("RAY-39");
  });

  it("reports health as it will be after the restore, not as it is", () => {
    const plan = planRestoreState(snapshot(), live({ taskStatuses: { 1: "Done", 2: "Done" } }));
    expect(plan.health[0].now.status).toBe("On track");
    expect(plan.health[0].after.status).toBe("Blocked"); // 1 of 2 is over the 30% threshold
  });

  it("honours --only", () => {
    expect(planRestoreState(snapshot(), live(), { only: ["CHOW"] }).ops).toEqual([]);
    expect(planRestoreState(snapshot(), live({ taskStatuses: { 1: "Done", 2: "Not started" } }), { only: ["RAY"] }).ops)
      .toHaveLength(1);
  });

  it("refuses to guess at categories the snapshot does not carry", () => {
    // The old snapshot has no comments, so a visitor's comment is
    // indistinguishable from a seeded one and must survive.
    const plan = planRestoreState(snapshot(), live({
      comments: [{ id: 1, taskNumber: 1, author: "Visitor", body: "hi", createdAt: new Date("2026-09-12T10:00:00.000Z") }],
    }));
    expect(kinds(plan)).toEqual([]);
    expect(plan.inert).toContain("comments");
    expect(plan.inert).toContain("drafts");
  });

  it("sweeps a visitor comment once the snapshot carries comments", () => {
    const seeded = { key: "RAY-1|2026-09-01T10:00:00.000Z|Ada", taskNumber: 1, author: "Ada", body: "seeded", createdAt: "2026-09-01T10:00:00.000Z" };
    const plan = planRestoreState(snapshot({ comments: [seeded] }), live({
      comments: [
        { id: 1, taskNumber: 1, author: "Ada", body: "seeded", createdAt: new Date("2026-09-01T10:00:00.000Z") },
        { id: 2, taskNumber: 1, author: "Visitor", body: "hi", createdAt: new Date("2026-09-12T10:00:00.000Z") },
      ],
    }));
    expect(kinds(plan)).toEqual(["Comment:delete"]);
    expect(plan.ops[0].label).toContain("Visitor");
    expect(plan.inert).not.toContain("comments");
  });

  it("puts a draft a visitor approved back to pending", () => {
    const draft = {
      id: 7, action: "create_task", status: "applied", confidence: "high",
      sourceEvent: { sourceId: "EV-1" }, sourceQuote: "Erin to provision the account",
      createdAt: new Date("2026-09-05T12:00:00.000Z"), resolvedAt: new Date("2026-09-12T09:00:00.000Z"),
      resolvedBy: 8, rejectedReason: null, appliedTaskId: 999,
    };
    const snap = snapshot({
      drafts: [{
        key: "create_task|2026-09-05T12:00:00.000Z|Erin to provision the account",
        action: "create_task", status: "pending", confidence: "high",
        sourceEventSourceId: "EV-1", sourceQuote: "Erin to provision the account",
        createdAt: "2026-09-05T12:00:00.000Z", resolvedAt: null, rejectedReason: null, appliedTaskNumber: null,
      }],
    });
    const plan = planRestoreState(snap, live({ drafts: [draft] }));
    expect(kinds(plan)).toEqual(["PendingAIChange:reset"]);
    expect(plan.ops[0].label).toBe("draft create_task applied → pending");
  });

  it("a sibling linked to a draft put back to pending gets its link reset to the restored placeholder (feature 3)", async () => {
    const base = { confidence: "high", sourceEvent: { sourceId: "EV-1" }, sourceEventId: 40, rejectedReason: null, resolvedBy: 8 };
    const blocker = {
      ...base, id: 7, action: "create_task", status: "applied", sourceQuote: "add the metrics block",
      createdAt: new Date("2026-09-05T12:00:00.000Z"), resolvedAt: new Date("2026-09-12T09:00:00.000Z"), appliedTaskId: 999,
      payload: { title: "Add the metrics block" },
    };
    const dependent = {
      ...base, id: 8, action: "create_task", status: "applied", sourceQuote: "then the dashboards",
      createdAt: new Date("2026-09-05T12:00:01.000Z"), resolvedAt: new Date("2026-09-10T09:00:00.000Z"), appliedTaskId: 102,
      payload: { title: "Migrate the dashboards", draftLinks: [
        { draftId: 7, title: "Add the metrics block", state: "linked", dependencyId: 158, blockedByTaskId: 999 },
        { draftId: 3, title: "Other", state: "kept_as_text" },
      ] },
    };
    const snapDraft = (d, status) => ({
      key: `create_task|${d.createdAt.toISOString()}|${d.sourceQuote}`, action: "create_task", status, confidence: "high",
      sourceEventSourceId: "EV-1", sourceQuote: d.sourceQuote, createdAt: d.createdAt.toISOString(),
      resolvedAt: status === "applied" ? d.resolvedAt.toISOString() : null, rejectedReason: null,
      appliedTaskNumber: status === "applied" ? 2 : null,
    });
    const snap = snapshot({ drafts: [snapDraft(blocker, "pending"), snapDraft(dependent, "applied")] });
    const plan = planRestoreState(snap, live({ drafts: [blocker, dependent] }));
    expect(plan.ops.map((o) => o.label)).toEqual([
      "draft create_task applied → pending",
      "draft create_task link to a draft put back to pending → pending",
    ]);
    const updates = [];
    const tx = {
      pendingAIChange: { update: async (a) => updates.push(a) },
      taskDependency: { findFirst: async ({ where }) => (where.taskId === 102 && where.blockedByTaskId === null ? { id: 201 } : null) },
    };
    for (const op of plan.ops) await op.run(tx);
    expect(updates[1]).toEqual({ where: { id: 8 }, data: { payload: { title: "Migrate the dashboards", draftLinks: [
      { draftId: 7, title: "Add the metrics block", state: "pending", dependencyId: 201 },
      { draftId: 3, title: "Other", state: "kept_as_text" },
    ] } } });
  });

  it("deletes a draft created after the baseline", () => {
    const draft = {
      id: 8, action: "draft_followup", status: "pending", confidence: "low",
      sourceEvent: null, sourceQuote: "later", createdAt: new Date("2026-09-14T12:00:00.000Z"),
      resolvedAt: null, resolvedBy: null, rejectedReason: null, appliedTaskId: null,
    };
    const plan = planRestoreState(snapshot({ drafts: [] }), live({ drafts: [draft] }));
    expect(kinds(plan)).toEqual(["PendingAIChange:delete"]);
  });

  it("says so rather than acting when the onboarding is gone", () => {
    const plan = planRestoreState(snapshot(), [{ prefix: "RAY", onboardings: [] }]);
    expect(plan.ops).toEqual([]);
    expect(plan.skipped[0]).toMatch(/missing/);
  });
});

describe("restore-state: dependencies (GAPS-PLAN feature 2)", () => {
  const taskDep = (n) => ({ id: 900 + n, label: null, resolvedAt: null, blockedByTask: { id: 100 + n, number: n } });
  const textDep = (label, resolvedAt = null) => ({ id: 950, label, resolvedAt, blockedByTask: null });

  it("an old snapshot (no dependencies field) means exactly its single blocker: a visitor's text blocker goes", () => {
    const plan = planRestoreState(snapshot(), live({ dependencies: { 2: [textDep("visitor note")] } }));
    expect(kinds(plan)).toEqual(["TaskDependency:reset"]);
    expect(plan.ops[0].label).toBe('RAY-2 dependencies ["visitor note"] → []');
  });

  it("restores a snapshot's task and text blockers, and the legacy column follows the first task blocker", async () => {
    const snap = snapshot();
    snap.companies[0].onboardings[0].tasks[1].dependencies = [
      { label: "platform sign-off", resolvedAt: null },
      { blockedByNumber: 1 },
    ];
    snap.companies[0].onboardings[0].tasks[1].blockedByNumber = 1;
    const plan = planRestoreState(snap, live());
    expect(kinds(plan).sort()).toEqual(["Task:reset", "TaskDependency:reset"]);
    const created = [];
    const tx = {
      task: { update: async () => {} },
      taskDependency: { deleteMany: async () => {}, create: async ({ data }) => created.push(data) },
    };
    for (const op of plan.ops) await op.run(tx);
    expect(created).toEqual([
      { taskId: 102, label: "platform sign-off", resolvedAt: null },
      { taskId: 102, blockedByTaskId: 101 },
    ]);
    expect(plan.ops.find((o) => o.table === "Task").label).toBe("RAY-2 blockedBy");
  });

  it("an un-ticked text blocker a visitor resolved is put back to open", () => {
    const snap = snapshot();
    snap.companies[0].onboardings[0].tasks[1].dependencies = [{ label: "budget approval", resolvedAt: null }];
    const plan = planRestoreState(snap, live({ dependencies: { 2: [textDep("budget approval", new Date("2026-09-12T10:00:00Z"))] } }));
    expect(kinds(plan)).toEqual(["TaskDependency:reset"]);
  });

  it("nothing to do when live dependencies already match", () => {
    const snap = snapshot();
    snap.companies[0].onboardings[0].tasks[1].dependencies = [{ blockedByNumber: 1 }];
    snap.companies[0].onboardings[0].tasks[1].blockedByNumber = 1;
    expect(planRestoreState(snap, live({ dependencies: { 2: [taskDep(1)] } })).ops).toEqual([]);
  });
});
