import {
  type SkillSource,
  SkillsExtension,
  skillEntry,
} from "@modelcontextprotocol/server/ext/skills";
import { forTenant } from "./db";
import {
  type CompanyPlaybook,
  getCompanyPlaybook,
  renderCompanyPlaybookSkill,
} from "./playbook";
import type { TenantContext } from "./tenant";
import { WEEKLY_REORDER_REVIEW_SKILL_MD } from "./widgets/generated";

export const SKILLS_BASE_URI = "skill://stockroom/";
export const SHARED_SKILL_URI = `${SKILLS_BASE_URI}weekly-reorder-review/SKILL.md`;
export const COMPANY_PLAYBOOK_URI = `${SKILLS_BASE_URI}company-playbook/SKILL.md`;

export type PlaybookLoader = (orgId: string) => Promise<CompanyPlaybook>;

/**
 * Creates a tenant-scoped MCP Skills extension (`io.modelcontextprotocol/skills`)
 * using @modelcontextprotocol/server/ext/skills.
 *
 * - Serves the shared `monthly-sales-review` skill (versioned in skills/monthly-sales-review/SKILL.md).
 * - Serves the caller's own `company-playbook` skill built from Neon via `forTenant` (never from input).
 * - Sets `cacheHint: { ttlMs: 0, cacheScope: "private" }` so per-company skill lists and files
 *   are never cached publicly across tenants.
 * - Uses `skillEntry(...)` so SHA-256 digests update automatically whenever playbook settings change,
 *   prompting clients to re-approve updated skill content.
 */
export function createTenantSkillsExtension(
  env: Env,
  ctx: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  customLoader?: PlaybookLoader
): SkillsExtension {
  const loadPlaybook: PlaybookLoader =
    customLoader ??
    ((orgId) =>
      forTenant(env, ctx, (client) => getCompanyPlaybook(client, orgId)));

  async function buildCompanyPlaybookMd(): Promise<string> {
    const playbook = await loadPlaybook(ctx.orgId);
    return renderCompanyPlaybookSkill(playbook);
  }

  const source: SkillSource = {
    async list() {
      const [shared, company] = await Promise.all([
        skillEntry(
          "weekly-reorder-review",
          { "SKILL.md": WEEKLY_REORDER_REVIEW_SKILL_MD },
          { baseUri: SKILLS_BASE_URI }
        ),
        buildCompanyPlaybookMd().then((md) =>
          skillEntry(
            "company-playbook",
            { "SKILL.md": md },
            { baseUri: SKILLS_BASE_URI }
          )
        ),
      ]);
      return { skills: [shared, company] };
    },

    async get(uri: string) {
      if (uri === SHARED_SKILL_URI) {
        return skillEntry(
          "weekly-reorder-review",
          { "SKILL.md": WEEKLY_REORDER_REVIEW_SKILL_MD },
          { baseUri: SKILLS_BASE_URI }
        );
      }
      if (uri === COMPANY_PLAYBOOK_URI) {
        const md = await buildCompanyPlaybookMd();
        return skillEntry(
          "company-playbook",
          { "SKILL.md": md },
          { baseUri: SKILLS_BASE_URI }
        );
      }
      return undefined;
    },

    async read(uri: string) {
      if (uri === SHARED_SKILL_URI) {
        return {
          text: WEEKLY_REORDER_REVIEW_SKILL_MD,
          mimeType: "text/markdown",
        };
      }
      if (uri === COMPANY_PLAYBOOK_URI) {
        const md = await buildCompanyPlaybookMd();
        return {
          text: md,
          mimeType: "text/markdown",
        };
      }
      return undefined;
    },
  };

  return new SkillsExtension({
    source,
    baseUri: SKILLS_BASE_URI,
    cacheHint: {
      ttlMs: 0,
      cacheScope: "private",
    },
  });
}
