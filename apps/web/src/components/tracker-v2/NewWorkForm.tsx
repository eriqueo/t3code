import type { EnvironmentId, TrackerV2Domain, TrackerV2SessionRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { randomUUID } from "~/lib/utils";
import { trackerV2Environment, useTrackerV2Write } from "~/state/trackerV2";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { newWorkId } from "./trackerV2.logic";

/** Creates a work item, already linked when it is for a conversation. */
export function NewWorkForm(props: {
  environmentId: EnvironmentId;
  domains: readonly TrackerV2Domain[];
  initialDomainId?: string | undefined;
  session?: TrackerV2SessionRef;
  onCreated: (work: { readonly id: string; readonly domainId: string }) => void;
  onCancel: () => void;
}) {
  const { domains } = props;
  const gt = useGT();
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [domainId, setDomainId] = useState(props.initialDomainId ?? domains[0]?.id ?? "");
  const [pickedTag, setPickedTag] = useState<string | null>(null);
  // Fixed per form: sending again after a lost answer is refused instead of creating a second item.
  const [idSuffix] = useState(() => randomUUID().slice(0, 6));
  const create = useTrackerV2Write(
    props.environmentId,
    trackerV2Environment.workCreate,
    gt`Could not create the work`,
  );
  const domain = domains.find((entry) => entry.id === domainId);
  const tags = domain?.tags ?? [];
  const tag = pickedTag !== null && tags.includes(pickedTag) ? pickedTag : (tags[0] ?? "project");
  const trimmedTitle = title.trim();

  const submit = async () => {
    if (trimmedTitle === "" || domain === undefined || create.disabled) return;
    const id = newWorkId(trimmedTitle, idSuffix);
    const created = await create.run({
      id,
      domainId,
      title: trimmedTitle,
      tag,
      summary: summary.trim(),
      actor: "eric",
      ...(props.session === undefined ? {} : { session: props.session }),
    });
    if (created) props.onCreated({ id, domainId });
  };

  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      aria-label={gt`New work`}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Label className="flex-col items-stretch">
        <T>Title</T>
        <Input
          autoFocus
          required
          value={title}
          maxLength={200}
          onChange={(event) => setTitle(event.currentTarget.value)}
        />
      </Label>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex min-w-0 flex-col gap-2">
          <Label render={<span />}>
            <T>Domain</T>
          </Label>
          <Select
            value={domainId}
            onValueChange={(next) => {
              if (next !== null) setDomainId(next);
            }}
          >
            <SelectTrigger aria-label={gt`Domain`} className="min-w-0">
              <SelectValue>{domain?.label ?? domainId}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {domains.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <Label render={<span />}>
            <T>Tag</T>
          </Label>
          <Select value={tag} onValueChange={setPickedTag}>
            <SelectTrigger aria-label={gt`Tag`} className="min-w-0">
              <SelectValue>{tag}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {tags.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {entry}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>
      <Label className="flex-col items-stretch">
        <T>Summary</T>
        <Textarea
          rows={2}
          value={summary}
          placeholder={gt`Optional`}
          onChange={(event) => setSummary(event.currentTarget.value)}
        />
      </Label>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost-muted" onClick={props.onCancel}>
          <T>Cancel</T>
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={create.disabled || trimmedTitle === "" || domain === undefined}
        >
          {props.session === undefined ? <T>Create Work</T> : <T>Create and Link</T>}
        </Button>
      </div>
    </form>
  );
}
