import * as Effect from "effect/Effect";

// Keep the upstream migration number for existing and incoming databases.
// HWC retains historical events and projections verbatim. New tool results are
// still reduced at ingest, so this does not reintroduce unserved image writes.
export default Effect.void;
