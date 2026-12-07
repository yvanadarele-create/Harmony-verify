/**
 * The agent registry.
 *
 * Agents are registered by id and semantic version, and a plan names the
 * versions it wants. An evaluation run therefore records not "the agents" but
 * a specific set of agent versions, which is what makes a six-month-old report
 * reproducible: you can ask the registry for the versions that report names
 * and get the same behaviour, even after the current versions have moved on.
 *
 * Two agents with the same id and different versions coexist. That is the
 * point. Retiring a version is a deliberate act, not a side effect of
 * deploying its successor.
 */

import { AgentPlanInvalid, type Agent } from "./types.ts";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a);
  const pb = SEMVER.exec(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (let i = 1; i <= 3; i += 1) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return d;
  }
  return 0;
}

export class AgentRegistry {
  private readonly byId = new Map<string, Map<string, Agent>>();

  register(agent: Agent): this {
    if (!SEMVER.test(agent.version)) {
      throw new AgentPlanInvalid(
        `Agent "${agent.id}" declares version "${agent.version}", which is not major.minor.patch. ` +
          `Versions are recorded on every report and resolved when one is reproduced, so they have to be ordered.`,
      );
    }
    const versions = this.byId.get(agent.id) ?? new Map<string, Agent>();
    if (versions.has(agent.version)) {
      throw new AgentPlanInvalid(`Agent "${agent.id}" version ${agent.version} is already registered.`);
    }
    versions.set(agent.version, agent);
    this.byId.set(agent.id, versions);
    return this;
  }

  /** The highest registered version of an id. */
  latest(id: string): Agent {
    const versions = this.byId.get(id);
    if (!versions || versions.size === 0) throw new AgentPlanInvalid(`No agent is registered under id "${id}".`);
    const best = [...versions.keys()].sort(compareVersions).at(-1) as string;
    return versions.get(best) as Agent;
  }

  /** A specific version, for reproducing an older report. */
  exact(id: string, version: string): Agent {
    const agent = this.byId.get(id)?.get(version);
    if (!agent) {
      const have = [...(this.byId.get(id)?.keys() ?? [])].sort(compareVersions);
      throw new AgentPlanInvalid(
        `Agent "${id}" version ${version} is not registered` +
          (have.length > 0 ? `; registered versions are ${have.join(", ")}.` : "."),
      );
    }
    return agent;
  }

  ids(): string[] {
    return [...this.byId.keys()].sort();
  }

  /** Every registered version, newest last. For the catalogue endpoint. */
  describe(): { id: string; version: string; title: string; execution: string; dimensions: string[]; scope: string }[] {
    const out: { id: string; version: string; title: string; execution: string; dimensions: string[]; scope: string }[] = [];
    for (const id of this.ids()) {
      for (const version of [...(this.byId.get(id) as Map<string, Agent>).keys()].sort(compareVersions)) {
        const a = this.exact(id, version);
        out.push({
          id: a.id,
          version: a.version,
          title: a.title,
          execution: a.execution,
          dimensions: [...a.dimensions],
          scope: a.governance.scope,
        });
      }
    }
    return out;
  }

  /**
   * Order a set of agents so every agent runs after the ones it depends on.
   *
   * A cycle is a plan that cannot run, and the error says which ids are
   * involved rather than hanging or silently dropping one.
   */
  plan(agents: readonly Agent[]): Agent[] {
    const present = new Map(agents.map((a) => [a.id, a]));
    for (const a of agents) {
      for (const dep of a.dependsOn) {
        if (!present.has(dep)) {
          throw new AgentPlanInvalid(
            `Agent "${a.id}" depends on "${dep}", which is not in the plan. An agent that reads another's ` +
              `findings cannot run without it.`,
          );
        }
      }
    }

    const ordered: Agent[] = [];
    const state = new Map<string, "visiting" | "done">();
    const path: string[] = [];

    const visit = (agent: Agent): void => {
      const s = state.get(agent.id);
      if (s === "done") return;
      if (s === "visiting") {
        throw new AgentPlanInvalid(
          `The agent plan has a dependency cycle: ${[...path, agent.id].join(" -> ")}.`,
        );
      }
      state.set(agent.id, "visiting");
      path.push(agent.id);
      for (const dep of [...agent.dependsOn].sort()) visit(present.get(dep) as Agent);
      path.pop();
      state.set(agent.id, "done");
      ordered.push(agent);
    };

    // Sorted so the plan is deterministic regardless of registration order.
    for (const a of [...agents].sort((x, y) => x.id.localeCompare(y.id))) visit(a);
    return ordered;
  }
}
