import type { EnvironmentId, TrackerV2WorkSummary } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { trackerV2Environment, useTrackerV2Write } from "~/state/trackerV2";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";

export function NewTagForm(props: {
  workTitle: string;
  onSave: (tag: string) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  return (
    <form
      className="w-32 shrink-0"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSave(String(new FormData(event.currentTarget).get("tag") ?? "").trim());
        props.onClose();
      }}
    >
      <Input
        autoFocus
        name="tag"
        size="compact"
        maxLength={40}
        aria-label={gt`New tag for ${{ title: props.workTitle }}`}
        placeholder={gt`New tag`}
        onBlur={props.onClose}
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onClose();
        }}
      />
    </form>
  );
}

/** A work item's tag. Pressing it picks another of the domain's tags or names a new one. */
export function TagEditor(props: {
  environmentId: EnvironmentId;
  work: Pick<TrackerV2WorkSummary, "id" | "tag" | "title">;
  tags: readonly string[];
}) {
  const { work } = props;
  const gt = useGT();
  const [naming, setNaming] = useState(false);
  const update = useTrackerV2Write(
    props.environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not change the tag`,
  );
  const save = (tag: string) => {
    if (tag !== "" && tag !== work.tag) void update.run({ id: work.id, tag, actor: "eric" });
  };

  if (naming) {
    return <NewTagForm workTitle={work.title} onSave={save} onClose={() => setNaming(false)} />;
  }
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="micro"
            variant="outline"
            disabled={update.disabled}
            aria-label={gt`Change tag: ${{ tag: work.tag }}`}
          />
        }
      >
        {work.tag}
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuRadioGroup value={work.tag} onValueChange={save}>
          {props.tags.map((tag) => (
            <MenuRadioItem key={tag} value={tag} closeOnClick>
              {tag}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem onClick={() => setNaming(true)}>
          <PlusIcon aria-hidden />
          <T>New tag…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
