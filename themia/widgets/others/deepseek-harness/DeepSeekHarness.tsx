import AgentChat, { type AgentChatProps } from '../agent/AgentChat.tsx';

export default function DeepSeekHarness(props: Omit<AgentChatProps, 'provider'>) {
  return <AgentChat {...props} provider="deepseekHarness" />;
}
