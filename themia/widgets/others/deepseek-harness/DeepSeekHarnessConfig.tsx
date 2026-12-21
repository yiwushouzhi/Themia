import AgentChatConfig, { type AgentChatConfigData } from '../agent/AgentChatConfig.tsx';

interface DeepSeekHarnessConfigProps {
  config: AgentChatConfigData;
  onChange: (config: AgentChatConfigData) => void;
}

export default function DeepSeekHarnessConfig(props: DeepSeekHarnessConfigProps) {
  return <AgentChatConfig {...props} provider="deepseekHarness" />;
}
