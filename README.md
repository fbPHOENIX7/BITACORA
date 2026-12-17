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

Para usar la bitácora con acceso privado desde más de un dispositivo, conectá Supabase. Cada dispositivo se autoriza una sola vez mediante un enlace enviado a tu correo; la sesión queda persistida y las modificaciones se actualizan en tiempo real.

## Configurar Supabase

1. Creá un proyecto en [Supabase](https://supabase.com/).
2. Abrí **SQL Editor** en el proyecto y ejecutá el contenido completo de [supabase/schema.sql](./supabase/schema.sql).
3. En **Authentication → URL Configuration**, agregá la URL publicada de BITÁCORA a las URLs permitidas de redirección.
4. En **Project Settings → API**, copiá el **Project URL** y la clave **anon / publishable**. Nunca uses la service-role key en el navegador.
5. Abrí BITÁCORA. La conexión al proyecto ya está preconfigurada; si hace falta, podés revisarla en **Ajustes y datos**.
6. En el primer ingreso de cada dispositivo, ingresá tu correo y pedí un enlace seguro. Al abrirlo, Supabase crea/autoriza tu cuenta y guarda la sesión en ese navegador. En las siguientes visitas no tenés que volver a iniciar sesión.

La tabla `entries` tiene Row Level Security: cada usuario solo puede leer, crear, modificar y borrar sus propios registros. El bucket `evidence` es privado y también está limitado a la carpeta del usuario autenticado.

### Recuperación de contraseña

En Supabase, configurá la URL del sitio en **Authentication → URL Configuration → Redirect URLs**. La app usa el origen actual como destino del enlace de recuperación.

## Publicar con GitHub Pages

1. En el repositorio, abrí **Settings → Pages**.
2. En **Build and deployment**, elegí **Deploy from a branch**.
3. Seleccioná la rama `main` y la carpeta `/ (root)`, y guardá.
4. GitHub Pages publica el sitio en `https://fbphoenix7.github.io/BITACORA/` y lo actualiza cuando se incorpora un commit a `main`.

**Importante:** el repositorio y la interfaz publicada son públicos. Eso no publica tus registros: los datos laborales y las evidencias quedan en Supabase, protegidos por autenticación, RLS y un bucket privado. El enlace de la aplicación no debe confundirse con un enlace público a tus datos.

## Copias y uso con ChatGPT

- **Exportar JSON:** descarga registros y adjuntos que el navegador o Supabase puedan recuperar.
- **Importar JSON:** combina registros por ID; los IDs coincidentes se actualizan y los demás se agregan.
- **ChatGPT:** las actividades que el usuario confirma en la conversación se depositan en una bandeja privada y se reflejan en la bitácora. Solo se copian los registros marcados como confirmados por el usuario; las notas privadas del sitio siguen excluidas de los informes.

## Desarrollo

No requiere compilación ni dependencias de build. Es HTML, CSS y JavaScript nativo. Supabase JS se carga dinámicamente desde esm.sh únicamente cuando se configura la conexión en la nube.

Archivos principales:
- `index.html`: estructura de la aplicación.
- `styles.css`: interfaz responsive.
- `app.js`: lógica, almacenamiento, calendario, informes y conexión Supabase.
- `supabase/schema.sql`: tabla, políticas RLS y bucket privado.
- `manifest.webmanifest` y `sw.js`: instalación PWA y caché de la interfaz.
