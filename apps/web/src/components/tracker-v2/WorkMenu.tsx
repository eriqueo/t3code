import type { EnvironmentId, TrackerV2WorkSummary } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ArchiveIcon, EllipsisIcon, FileTextIcon, PlusIcon, UnlinkIcon } from "lucide-react";
import { useRef } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { trackerV2Environment, useTrackerV2Write } from "~/state/trackerV2";

import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { WORK_STATUS_LABEL, WORK_STATUSES } from "./trackerV2.logic";

/** The controls a work item rarely needs, behind one button. */
export function WorkMenu(props: {
  environmentId: EnvironmentId;
  work: TrackerV2WorkSummary;
  tags: readonly string[];
  onNewTag: () => void;
  onTag: (tag: string) => void;
  /** Null when the work has a plan or one is being written. */
  onWritePlan: (() => void) | null;
}) {
  const { environmentId, work } = props;
  const gt = useGT();
  const resolve = useMessages();
  const update = useTrackerV2Write(
    environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not change the status`,
  );
  const unlink = useTrackerV2Write(
    environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not unlink the conversation`,
  );
  const archive = useTrackerV2Write(
    environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not archive the work`,
  );
  const { title } = work;
  // An item that opened a field leaves focus there; the others give it back to the button.
  const openedField = useRef(false);
  const openField = (open: () => void) => () => {
    openedField.current = true;
    open();
  };
  const confirmArchive = async () => {
    const approved = await requestConfirmDialog(
      gt`Archive “${{ title }}”? It leaves the work list and becomes Done. Show Done lists it again.`,
    );
    if (approved === true) await archive.run({ id: work.id, status: "done", actor: "eric" });
  };
  const setStatus = (value: string) => {
    const status = WORK_STATUSES.find((entry) => entry === value);
    if (status !== undefined && status !== work.status) {
      void update.run({ id: work.id, status, actor: "eric" });
    }
  };
  return (
    <Menu
      onOpenChange={(open) => {
        if (open) openedField.current = false;
      }}
    >
      <MenuTrigger
        render={<Button size="icon-xs" variant="ghost-muted" aria-label={gt`More actions`} />}
      >
        <EllipsisIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end" finalFocus={() => !openedField.current}>
        <MenuSub>
          <MenuSubTrigger density="touch" disabled={update.disabled}>
            <T>Change Status</T>
          </MenuSubTrigger>
          <MenuSubPopup>
            <MenuRadioGroup value={work.status} onValueChange={setStatus}>
              {WORK_STATUSES.map((status) => (
                <MenuRadioItem key={status} value={status} closeOnClick>
                  {resolve(WORK_STATUS_LABEL[status])}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSubPopup>
        </MenuSub>
        <MenuSub>
          <MenuSubTrigger density="touch" disabled={update.disabled}>
            <T>Change Tag</T>
          </MenuSubTrigger>
          <MenuSubPopup>
            <MenuRadioGroup value={work.tag} onValueChange={props.onTag}>
              {props.tags.map((tag) => (
                <MenuRadioItem key={tag} value={tag} closeOnClick>
                  {tag}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
            <MenuSeparator />
            <MenuItem onClick={openField(props.onNewTag)}>
              <PlusIcon aria-hidden />
              <T>New tag…</T>
            </MenuItem>
          </MenuSubPopup>
        </MenuSub>
        <MenuSeparator />
        {props.onWritePlan === null ? null : (
          <MenuItem
            density="touch"
            disabled={update.disabled}
            onClick={openField(props.onWritePlan)}
          >
            <FileTextIcon aria-hidden />
            <T>Write a Plan</T>
          </MenuItem>
        )}
        {work.session === null ? null : (
          <MenuItem
            density="touch"
            disabled={unlink.disabled}
            onClick={() => void unlink.run({ id: work.id, session: null, actor: "eric" })}
          >
            <UnlinkIcon aria-hidden />
            <T>Unlink Conversation</T>
          </MenuItem>
        )}
        {work.status === "done" ? null : (
          <MenuItem
            density="touch"
            disabled={archive.disabled}
            onClick={() => void confirmArchive()}
          >
            <ArchiveIcon aria-hidden />
            <T>Archive Work</T>
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}
