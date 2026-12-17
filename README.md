# BITÁCORA · by Nico -

Aplicación privada para registrar jornadas laborales, objetivos, actividades, interrupciones, evidencias y resultados. Interfaz responsive y PWA instalable.

## Qué incluye

- **Mi jornada:** línea de tiempo cronológica, objetivos y pendientes, carga/edición de registros y métricas del día.
- **Calendario:** vistas mensual, semanal y diaria, con eventos diferenciados por categoría.
- **Informes:** resúmenes diarios, semanales, mensuales o por rango personalizado; excluyen las notas privadas y se pueden imprimir/guardar como PDF.
- **Evidencias:** adjuntos de imágenes, documentos y videos (hasta 20 MB por archivo) y enlaces de respaldo.
- **Datos:** exportación e importación JSON, incluyendo evidencias disponibles; copia de un resumen de jornada para pegar manualmente en ChatGPT.
- **Privacidad:** modo local en este navegador o conexión opcional a Supabase con autenticación, RLS y bucket privado.

## Estado de almacenamiento

La aplicación puede abrirse sin configurar servicios externos. En ese caso funciona en **modo local**: registros en localStorage y evidencias en IndexedDB del navegador. Ese modo no sincroniza dispositivos y no debe confundirse con una cuenta protegida por contraseña.

Para usar la bitácora con acceso privado desde más de un dispositivo, configurá Supabase siguiendo estos pasos.

## Configurar Supabase

1. Creá un proyecto en [Supabase](https://supabase.com/).
2. Abrí **SQL Editor** en el proyecto y ejecutá el contenido completo de [supabase/schema.sql](./supabase/schema.sql).
3. En **Authentication → Users**, creá tu usuario con tu email y una contraseña segura. No habilites registros públicos si no los necesitás.
4. En **Project Settings → API**, copiá el **Project URL** y la clave **anon / publishable**. Nunca uses la service-role key en el navegador.
5. Abrí BITÁCORA, entrá a **Ajustes y datos**, pegá la URL y la clave pública y seleccioná **Guardar y conectar**.
6. Iniciá sesión con el usuario que creaste en Supabase.

La tabla `entries` tiene Row Level Security: cada usuario solo puede leer, crear, modificar y borrar sus propios registros. El bucket `evidence` es privado y también está limitado a la carpeta del usuario autenticado.

### Recuperación de contraseña

En Supabase, configurá la URL del sitio en **Authentication → URL Configuration → Redirect URLs**. La app usa el origen actual como destino del enlace de recuperación.

## Publicar con Netlify

1. Entrá a [Netlify](https://www.netlify.com/) e iniciá sesión.
2. Elegí **Add new site → Import an existing project → GitHub**.
3. Seleccioná el repositorio privado `fbPHOENIX7/BITACORA`.
4. Configurá la rama `main`, dejá el comando de build vacío y usá `.` como directorio de publicación.
5. Publicá el sitio. Netlify va a actualizarlo cada vez que se incorpore un commit a `main`.

**Importante:** que el repositorio de GitHub sea privado no vuelve privado automáticamente al sitio publicado. El contenido de la aplicación puede ser accesible por URL; los datos laborales en la nube están protegidos por Supabase Auth y las políticas RLS del SQL. No cargues datos en modo local desde un dispositivo compartido.

## Copias y uso con ChatGPT

- **Exportar JSON:** descarga registros y adjuntos que el navegador o Supabase puedan recuperar.
- **Importar JSON:** combina registros por ID; los IDs coincidentes se actualizan y los demás se agregan.
- **ChatGPT:** copiá el resumen de una jornada, pegalo en una conversación y, si recibís un JSON compatible, importalo manualmente. No existe sincronización automática con ChatGPT.

## Desarrollo

No requiere compilación ni dependencias de build. Es HTML, CSS y JavaScript nativo. Supabase JS se carga dinámicamente desde esm.sh únicamente cuando se configura la conexión en la nube.

Archivos principales:
- `index.html`: estructura de la aplicación.
- `styles.css`: interfaz responsive.
- `app.js`: lógica, almacenamiento, calendario, informes y conexión Supabase.
- `supabase/schema.sql`: tabla, políticas RLS y bucket privado.
- `manifest.webmanifest` y `sw.js`: instalación PWA y caché de la interfaz.
