import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";

export function renderDecisionDigestFeedRow(
  entry: Extract<ThreadFeedEntry, { type: "activity-group" }>,
) {
  const item = entry.activities[0]?.projectedItem.item;
  if (entry.activities.length !== 1 || item?.type !== "decision_digest") return null;
  return (
    <View key={item.id}>
      <Text>{item.digest.title}</Text>
      {item.digest.decisions.map((decision) => (
        <Text key={decision.key}>{decision.title}</Text>
      ))}
      {item.digest.waits.map((wait, index) => (
        <Text key={wait.key ?? index}>{wait.text}</Text>
      ))}
    </View>
  );
}
