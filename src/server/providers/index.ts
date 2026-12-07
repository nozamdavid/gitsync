import type { ProviderType } from '../../shared/types.js';
import type { GitProvider } from './types.js';
import { githubProvider } from './github.js';
import { tangledProvider } from './tangled.js';
import { giteaProvider } from './gitea.js';
import { gitlabProvider } from './gitlab.js';

const PROVIDERS: Record<ProviderType, GitProvider> = {
  github: githubProvider,
  tangled: tangledProvider,
  gitea: giteaProvider,
  gitlab: gitlabProvider,
};

export function getProvider(type: ProviderType): GitProvider {
  const provider = PROVIDERS[type];
  if (!provider) {
    throw new Error(`Unsupported git provider: ${String(type)}`);
  }
  return provider;
}

export { githubProvider, tangledProvider, giteaProvider, gitlabProvider };
export type { GitProvider, GitTransportAuth, VerifyAuthResult, CreateRepoOptions } from './types.js';
