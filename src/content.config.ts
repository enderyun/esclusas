import { defineCollection, reference } from 'astro:content';
import { z } from 'astro/zod';
import { yamlCoreLoader } from './lib/yaml-loader';

export const isoDate = z.iso.date('Expected valid YYYY-MM-DD calendar date');

export const slugPattern = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Expected lowercase slug with hyphens');

export const httpUrl = z.url({
  protocol: /^https?$/,
  error: 'Expected a valid http(s) URL',
});

export const ENTITY_TYPES = ['publica', 'privada_panama', 'multinacional'] as const;
export const INCIDENT_STATUSES = ['confirmado', 'reportado_sin_confirmar', 'desmentido'] as const;
export const INCIDENT_TYPES = [
  'filtracion',
  'ransomware',
  'acceso_no_autorizado',
  'exposicion_configuracion',
  'otro',
] as const;
export const RISK_LEVELS = ['critico', 'alto', 'medio', 'bajo'] as const;
export const EXPOSED_DATA_CATEGORIES = [
  'cedula',
  'salud',
  'financieros',
  'credenciales',
  'biometricos',
  'contacto',
  'otros',
] as const;
export const SOURCE_TYPES = ['oficial', 'prensa', 'resolucion', 'investigacion'] as const;

const entidades = defineCollection({
  loader: yamlCoreLoader({ base: './src/content/entidades' }),
  schema: z.object({
    id: slugPattern,
    nombre: z.string().min(1),
    siglas: z.string().min(1).optional(),
    nombres_anteriores: z.array(z.string().min(1)).optional(),
    tipo: z.enum(ENTITY_TYPES),
    sector: z.string().min(1),
  }),
});

const incidentes = defineCollection({
  loader: yamlCoreLoader({ base: './src/content/incidentes' }),
  schema: z.object({
    id: slugPattern,
    entidad_id: reference('entidades'),
    estado: z.enum(INCIDENT_STATUSES),
    tipo_incidente: z.enum(INCIDENT_TYPES),
    fecha_publicacion: isoDate,
    fecha_incidente: isoDate.optional(),
    riesgo: z.enum(RISK_LEVELS),
    personas_afectadas: z.union([z.string().min(1), z.number().int().nonnegative()]).optional(),
    titulo: z.string().min(1),
    resumen: z.string().min(1),
    hechos: z.string().min(1),
    datos_expuestos: z.array(z.enum(EXPOSED_DATA_CATEGORIES)).min(1),
    datos_expuestos_detalle: z.string().min(1).optional(),
    alcance_panama: z.string().min(1).optional(),
    respuesta_entidad: z.string().min(1),
    recomendaciones: z.string().min(1),
    fuentes: z
      .array(
        z.object({
          titulo: z.string().min(1),
          url: httpUrl,
          url_archivo: httpUrl.optional(),
          medio: z.string().min(1),
          fecha: isoDate,
          tipo: z.enum(SOURCE_TYPES),
        }),
      )
      .min(1),
    fecha_revision: isoDate,
    correcciones: z
      .array(
        z.object({
          fecha: isoDate,
          descripcion: z.string().min(1),
        }),
      )
      .optional(),
  }),
});

export const collections = { entidades, incidentes };
