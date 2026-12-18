import { ENTITY_LOGO_MAP } from 'virtual:esclusas-logos';
import type { Entidad } from './schemas';

export const PLACEHOLDER_LOGO_BY_TYPE: Record<Entidad['tipo'], string> = {
  publica: '/logos/entidad-publica.svg',
  privada_panama: '/logos/entidad-privada.svg',
  multinacional: '/logos/entidad-multinacional.svg',
};

export interface ResolvedEntityLogo {
  src: string;
  isCustom: boolean;
}

export function resolveEntityLogo(entidad: Pick<Entidad, 'id' | 'tipo'>): ResolvedEntityLogo {
  const custom = ENTITY_LOGO_MAP[entidad.id];
  if (custom) {
    return { src: custom, isCustom: true };
  }
  return { src: PLACEHOLDER_LOGO_BY_TYPE[entidad.tipo], isCustom: false };
}

export function getCustomLogoMap(entidades: readonly Pick<Entidad, 'id'>[]): Record<string, string> {
  return Object.fromEntries(
    entidades.flatMap((entidad) => {
      const custom = ENTITY_LOGO_MAP[entidad.id];
      return custom ? [[entidad.id, custom] as const] : [];
    }),
  );
}
