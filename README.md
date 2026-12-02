# Kuraizu

**Kuraizu** es una red social sencilla y descentralizada, con un estilo parecido a Discord, pero sin servidor central.

🌐 **Pruébala aquí:** [https://kuraizu.surge.sh](https://kuraizu.surge.sh)

## Capturas

| Escritorio | Ajustes | Móvil |
|---|---|---|
| ![Kuraizu en escritorio](docs/screenshots/home.jpg) | ![Ajustes de Kuraizu](docs/screenshots/settings.jpg) | ![Kuraizu en móvil](docs/screenshots/mobile.jpg) |

## ¿Qué es Kuraizu?

Kuraizu es un lugar para chatear en salas con otras personas, pero con una idea diferente:

- **No hay servidor central guardando tus conversaciones.**
- **Tus datos se guardan en tu propio dispositivo** (en tu navegador).
- **Puedes llevarte tu perfil contigo** exportando un archivo de respaldo e importándolo en otro dispositivo.

La idea es simple: tú controlas tu información.

## ¿Cómo funciona? (sin tecnicismos)

Imagina que en vez de enviar todos los mensajes a una “oficina central”, los navegadores se conectan directamente entre sí cuando están en la misma sala.

- Cuando entras a una sala, tu navegador intenta conectarse con las personas que están ahí en ese momento.
- Si alguien no está conectado, no recibe los mensajes en vivo.
- Tu historial se guarda en tu dispositivo, para que puedas verlo después.

Por eso Kuraizu se siente como un chat, pero funciona de forma más directa entre personas.

## Qué puedes hacer

- **Crear tu perfil**: nombre, foto, banner y bio.
- **Entrar a salas**: únete por nombre/ID o crea una nueva al entrar.
- **Chatear en tiempo real** con quienes estén conectados en la sala.
- **Mensajes directos**: abre el perfil de alguien y pulsa “Mensaje directo”.
- **Menciones**: escribe `@tu-placa` o `@tu-nombre`; se resaltan en el chat.
- **Notificaciones**: avisos del navegador para menciones y mensajes directos (opcional).
- **Ver perfiles** de otras personas haciendo clic en su nombre o avatar.
- **Copiar enlace de sala** para invitar a alguien.
- **Eliminar salas creadas** desde la lista de canales. La sala principal no se puede borrar.
- **Personalizar la apariencia**: temas, tamaño de texto, reducir movimiento y fondo personalizado.
- **Exportar/importar respaldo**: guarda tu perfil e identidad en un archivo JSON y restáuralo en otro dispositivo.

## Cómo usarlo

1. Abre [https://kuraizu.surge.sh](https://kuraizu.surge.sh).
2. Configura tu perfil en **Ajustes** (ícono de engranaje).
3. Entra a una sala o crea una nueva con el botón **+**.
4. Comparte el enlace de la sala con el botón de copiar.
5. Chatea con las personas conectadas en ese momento.
6. Haz clic en el avatar o nombre de alguien para ver su perfil y abrir un mensaje directo.
7. Si quieres avisos de menciones y mensajes directos, actívalos en **Ajustes → Notificaciones**.

### Importante sobre el respaldo

Cuando exportas tu respaldo, el archivo incluye tu identidad y tus datos locales. **Guárdalo en un lugar seguro y no lo compartas con nadie.**

Si borras los datos del navegador y no tienes respaldo, perderás tu información local.

## Ejecutar el proyecto en tu computadora

Si quieres probarlo o modificarlo:

```bash
npm install
npm run dev
```

Para crear la versión lista para publicar:

```bash
npm run build
```

## Publicar en Surge.sh

El proyecto está preparado para publicarse como sitio estático. Ejemplo:

```bash
npm run build
npx surge dist kuraizu.surge.sh
```

> Puedes cambiar el dominio por el tuyo.

## Tecnologías

- [Vite](https://vite.dev/) + TypeScript
- [Trystero](https://github.com/dmotz/trystero) para conexión P2P entre navegadores
- [Dexie.js](https://dexie.org/) + IndexedDB para guardar datos localmente
- [Surge.sh](https://surge.sh/) para publicar el sitio estático

## Estado del proyecto

Kuraizu es un MVP en evolución. Todavía puede mejorar en conexión entre redes, funciones sociales y experiencia móvil, pero ya es usable para probar la idea de una red social más personal y descentralizada.

## Licencia

Este proyecto está bajo licencia [MIT](./LICENSE).
