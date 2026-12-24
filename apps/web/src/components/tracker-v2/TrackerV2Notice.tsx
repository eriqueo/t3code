import { T, Var } from "gt-react";

import { Alert, AlertDescription, AlertTitle } from "../ui/alert";

export function TrackerV2Notice(props: { error?: string | undefined; stale: boolean }) {
  return (
    <Alert variant="notice">
      <AlertTitle>
        {props.stale ? <T>Showing the last answer from Tracker</T> : <T>Tracker did not answer</T>}
      </AlertTitle>
      <AlertDescription className="wrap-anywhere">
        <T>
          <Var>{props.error}</Var> This view retries by itself.
        </T>
      </AlertDescription>
    </Alert>
  );
}
