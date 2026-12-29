import test from "node:test";
import assert from "node:assert/strict";
import { discoverUploads } from "./auto-translate.mjs";

test("queues new uploads from both channels without buying old translations", () => {
  const old = [{ id: "old-main" }, { id: "old-mk2" }];
  const feeds = [...old, { id: "new-main" }, { id: "new-mk2" }];
  const state = discoverUploads(null, old, feeds);
  assert.deepEqual(state.pending.map((v) => v.id), ["new-main", "new-mk2"]);
  assert.deepEqual(discoverUploads(state, feeds, feeds), state);
});

test("pending uploads survive catalog refreshes and failed translation attempts", () => {
  const state = { known: ["old", "new"], pending: [{ id: "new", attempts: 1 }] };
  assert.deepEqual(discoverUploads(state, [{ id: "new" }], [{ id: "new" }]), state);
});

test("empty installations establish a baseline without a translation backlog", () => {
  assert.deepEqual(discoverUploads(null, [], [{ id: "existing" }]).pending, []);
});
