import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { redactUrlCredentialsInValue } from "@t3tools/shared/urlCredentials";

/** Tool results can echo signed URLs, such as GitHub's tokenized `download_url`; keep them out of the transcript. */
export function redactToolUrlCredentials(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  switch (item.type) {
    case "dynamic_tool": {
      const input = redactUrlCredentialsInValue(item.input);
      const output = redactUrlCredentialsInValue(item.output);
      return input === item.input && output === item.output ? item : { ...item, input, output };
    }
    case "command_execution": {
      const input = redactUrlCredentialsInValue(item.input);
      const output = redactUrlCredentialsInValue(item.output);
      return input === item.input && output === item.output ? item : { ...item, input, output };
    }
    default:
      return item;
  }
}
