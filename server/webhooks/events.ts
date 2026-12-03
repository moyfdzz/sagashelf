/**
 * The events a person can ask a webhook to receive (SAG-28, ADR-030). `webhook.test` is not one of
 * them: it is sent on request, to one endpoint, and never chosen. `webhook_endpoints.event_types`
 * holds the ones a person ticked; an endpoint with none receives only the test. There is one today, so
 * the type is that one name; a second event joins it as a union (`typeof a | typeof b`) and is added
 * to the choices of the settings page.
 */
export const episodeAiredEvent = "episode.aired";

export type SubscribableEvent = typeof episodeAiredEvent;
