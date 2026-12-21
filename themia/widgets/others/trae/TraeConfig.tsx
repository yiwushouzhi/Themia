import AgentChatConfig, { type AgentChatConfigData } from '../agent/AgentChatConfig.tsx';

interface TraeConfigData extends AgentChatConfigData {
  traecliPath?: string;
}

interface TraeConfigProps {
  config: TraeConfigData;
  onChange: (config: TraeConfigData) => void;
}

export default function TraeConfig(props: TraeConfigProps) {
  return (
    <AgentChatConfig
      provider="trae"
      config={{ ...props.config, cliPath: props.config.cliPath ?? props.config.traecliPath }}
      onChange={props.onChange}
    />
  );
}
