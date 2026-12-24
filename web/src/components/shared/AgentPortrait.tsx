const PORTRAITS: Record<string, string> = {
  lead: "/brand/forma/engineer.webp",
  impl: "/brand/forma/lead.webp",
  designer: "/brand/forma/pm.webp",
  design: "/brand/forma/pm.webp",
  verifier: "/brand/forma/design.webp",
  check: "/brand/forma/design.webp",
};

export function portraitSrc(agentKey?: string): string {
  return (agentKey && PORTRAITS[agentKey]) || "/brand/forma/engineer.webp";
}

export function AgentPortrait({
  agentKey,
  size = 36,
  alt = "",
}: {
  agentKey?: string;
  size?: number;
  alt?: string;
}) {
  return (
    <img
      className="agent-portrait"
      src={portraitSrc(agentKey)}
      width={size}
      height={size}
      alt={alt}
      aria-hidden={alt ? undefined : true}
    />
  );
}
