import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import {
  pickThreadWork,
  trackerV2Environment,
  useTrackerV2Domains,
  useTrackerV2WorkList,
  useTrackerV2Write,
} from "../state/trackerV2";
import { useThreadPlacementPickerStore } from "../threadPlacement";
import { TrackerV2Notice } from "./tracker-v2/TrackerV2Notice";
import { UnlinkedThreadPanel } from "./tracker-v2/UnlinkedThreadPanel";
import { Button } from "./ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Skeleton } from "./ui/skeleton";

export function ThreadPlacementPicker() {
  const target = useThreadPlacementPickerStore((store) => store.target);
  const close = useThreadPlacementPickerStore((store) => store.close);
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {target ? (
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Move to</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Placement key={scopedThreadKey(target)} target={target} onDone={close} />
          </DialogPanel>
        </DialogPopup>
      ) : null}
    </Dialog>
  );
}

function Placement({ target, onDone }: { target: ScopedThreadRef; onDone: () => void }) {
  const gt = useGT();
  const { environmentId, threadId } = target;
  const domains = useTrackerV2Domains(environmentId);
  const list = useTrackerV2WorkList(environmentId, { sessionId: threadId, status: "all" });
  const update = useTrackerV2Write(environmentId, trackerV2Environment.workUpdate, gt`Not moved`);
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState("");
  const error = domains.error ?? list.error;
  if (error) return <TrackerV2Notice error={error} stale={false} />;
  if (!domains.data || !list.data) return <Skeleton className="h-40" />;
  const work = pickThreadWork(list.data.items, threadId);
  if (!work) return <UnlinkedThreadPanel threadRef={target} />;
  const domainId = picked ?? work.domainId;
  const domain = domains.data.domains.find((entry) => entry.id === domainId);
  const move = async (tag: string) => {
    if (!domain || !tag || update.disabled) return;
    if (await update.run({ id: work.id, domainId, tag, actor: "eric" })) onDone();
  };
  return (
    <div className="space-y-3">
      <p className="text-sm">{work.title}</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label={gt`Domain`}>
        {domains.data.domains.map((entry) => (
          <Button
            key={entry.id}
            size="sm"
            variant={entry.id === domainId ? "secondary" : "outline"}
            aria-pressed={entry.id === domainId}
            disabled={update.pending}
            onClick={() => setPicked(entry.id)}
          >
            {entry.label}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label={gt`Filter by tag`}>
        {domain?.tags.map((tag) => (
          <Button
            key={tag}
            size="sm"
            variant="outline"
            disabled={update.disabled || (work.domainId === domainId && work.tag === tag)}
            onClick={() => void move(tag)}
          >
            {tag}
          </Button>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void move(name.trim());
        }}
      >
        <Input
          aria-label={gt`New tag for ${{ title: work.title }}`}
          placeholder={gt`New tag`}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" disabled={!domain || update.disabled || !name.trim()}>
          <T>Move</T>
        </Button>
      </form>
    </div>
  );
}
