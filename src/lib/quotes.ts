// The engines write their messages with straight quotes, as they are typed; the page shows them with
// the site's curly ones. Only for prose: never for a config line or a command on its own.
export const curly = (text: string) => text.replace(/"([^"\n]*)"/g, '“$1”').replace(/([A-Za-z0-9])'(?=[A-Za-z])/g, '$1’');
