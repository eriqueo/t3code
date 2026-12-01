import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { readThreadShell } from "../state/entities";
import {
  placeThread,
  placeThreadInNewSubdomain,
  readThreadPlacementMenu,
  useThreadPlacementPickerStore,
} from "../threadPlacement";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";

/** Files one conversation under a tracker domain and subdomain. Mounted once per layout. */
export function ThreadPlacementPicker() {
  const target = useThreadPlacementPickerStore((store) => store.target);
  const domain = useThreadPlacementPickerStore((store) => store.domain);
  const key = useThreadPlacementPickerStore((store) => store.key);
  const close = useThreadPlacementPickerStore((store) => store.close);
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {target ? (
        <ThreadPlacementPickerContent
          key={key}
          target={target}
          initialDomain={domain}
          onDone={close}
        />
      ) : null}
    </Dialog>
  );
}

function ThreadPlacementPickerContent(props: {
  target: ScopedThreadRef;
  initialDomain: string | null;
  onDone: () => void;
}) {
  const gt = useGT();
  const menu = readThreadPlacementMenu(props.target);
  const [domainId, setDomainId] = useState(props.initialDomain ?? menu?.current?.domain ?? null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const title = readThreadShell(props.target)?.title ?? gt("this conversation");
  const domain = menu?.catalogue.find((entry) => entry.id === domainId) ?? null;
  const currentDomain = menu?.catalogue.find((entry) => entry.id === menu.current?.domain);
  const currentLabel = menu?.current
    ? [
        currentDomain?.label ?? menu.current.domain,
        currentDomain?.subdomains.find((sub) => sub.id === menu.current?.subdomain)?.label ??
          menu.current.subdomain,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const finish = (saved: Promise<boolean>) => {
    setSaving(true);
    void saved.then((ok) => (ok ? props.onDone() : setSaving(false)));
  };
  const createAndMove = () => {
    if (domain && name.trim())
      finish(placeThreadInNewSubdomain(props.target, domain.id, name.trim()));
  };

  return (
    <DialogPopup className="max-w-md">
      <DialogHeader>
        <DialogTitle>
          <T>Move to</T>
        </DialogTitle>
        <DialogDescription>
          {menu === null
            ? gt("The tracker hub is not available from this conversation's machine.")
            : currentLabel
              ? gt('"{title}" is in {place}.', { title, place: currentLabel })
              : gt('Choose a domain and subdomain for "{title}".', { title })}
        </DialogDescription>
      </DialogHeader>
      {menu === null ? null : (
        <DialogPanel>
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt("Domain")}>
              {menu.catalogue.map((entry) => (
                <Button
                  key={entry.id}
                  size="sm"
                  variant={entry.id === domainId ? "secondary" : "outline"}
                  aria-pressed={entry.id === domainId}
                  onClick={() => setDomainId(entry.id)}
                >
                  {entry.label}
                </Button>
              ))}
            </div>
            {domain === null ? null : (
              <>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt("Subdomain")}>
                  {domain.subdomains.map((sub) => {
                    const here =
                      menu.current?.domain === domain.id && menu.current.subdomain === sub.id;
                    return (
                      <Button
                        key={sub.id}
                        size="sm"
                        variant={here ? "secondary" : "outline"}
                        disabled={here || saving}
                        onClick={() =>
                          finish(
                            placeThread(props.target, { domain: domain.id, subdomain: sub.id }),
                          )
                        }
                      >
                        {sub.label}
                      </Button>
                    );
                  })}
                </div>
                <Input
                  autoFocus={props.initialDomain !== null}
                  aria-label={gt("New subdomain name")}
                  placeholder={gt("New subdomain in {domain}", { domain: domain.label })}
                  value={name}
                  maxLength={60}
                  onChange={(event) => setName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      createAndMove();
                    }
                  }}
                />
              </>
            )}
          </div>
        </DialogPanel>
      )}
      <DialogFooter>
        {menu?.placed ? (
          <Button
            variant="ghost"
            className="me-auto"
            disabled={saving}
            onClick={() => finish(placeThread(props.target, null))}
          >
            <T>Remove from domain</T>
          </Button>
        ) : null}
        <Button variant="outline" onClick={props.onDone}>
          <T>Cancel</T>
        </Button>
        <Button disabled={domain === null || name.trim() === "" || saving} onClick={createAndMove}>
          <T context="verb: create the subdomain and move the conversation into it">
            Create and move
          </T>
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}
