import AgentChat, { type AgentChatProps } from '../agent/AgentChat.tsx';

export interface TraeProps extends Omit<AgentChatProps, 'provider' | 'cliPath'> {
  cliPath?: string;
  /** Legacy name used by the original single-turn widget. */
  traecliPath?: string;
}

export default function Trae(props: TraeProps) {
  return <AgentChat {...props} provider="trae" cliPath={props.cliPath ?? props.traecliPath} />;
}
