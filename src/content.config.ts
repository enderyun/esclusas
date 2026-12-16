import { defineCollection, reference } from 'astro:content';
import { entidadSchema, incidenteSchema } from './lib/schemas';
import { yamlCoreLoader } from './lib/yaml-loader';

const entidades = defineCollection({
  loader: yamlCoreLoader({ base: './src/content/entidades' }),
  schema: entidadSchema,
});

const incidentes = defineCollection({
  loader: yamlCoreLoader({ base: './src/content/incidentes' }),
  schema: incidenteSchema.extend({ entidad_id: reference('entidades') }),
});

export const collections = { entidades, incidentes };
