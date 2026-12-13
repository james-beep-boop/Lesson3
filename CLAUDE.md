@AGENTS.md

## Claude only

- On the Spark, agentd runs Claude without loading this file automatically; its prompt tells it to
  read `AGENTS.md`. Keep shared rules there, not here.
- The `payload` skill (`.claude/skills/payload/`) is available in interactive sessions; its
  `reference/` files are readable by any agent.
