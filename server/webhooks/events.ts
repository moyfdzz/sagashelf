/**
 * The events a person can ask a webhook to receive (SAG-28, ADR-030). `webhook.test` is not one of
 * them: it is sent on request, to one endpoint, and never chosen. `webhook_endpoints.event_types`
 * holds the ones a person ticked; an endpoint with none receives only the test. A new event joins
 * the union below and gets a box on the settings page.
 */
export const episodeAiredEvent = "episode.aired";

/** A new volume of a manga someone is reading (SAG-103, ADR-082). */
export const volumeReleasedEvent = "volume.released";

export type SubscribableEvent =
  typeof episodeAiredEvent | typeof volumeReleasedEvent;
