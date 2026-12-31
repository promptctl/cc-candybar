import assert from "node:assert/strict";

const parts = ["fixed", "soft", "brass", "wing"];
export function numericPose({ x, y, angle, vx, vy, spin, sleeping }) {
  return [x, y, angle, vx, vy, spin, sleeping];
}
function namedContact(contact, names) {
  const { from, to, ...values } = contact;
  assert.ok(names.has(from) && names.has(to));
  return { from: names.get(from), to: names.get(to), ...values };
}
export function trace(study) {
  const names = study.contactNames();
  return {
    samples: study
      .history()
      .map(
        ({
          tick,
          revision,
          tiles,
          print,
          contacts,
          placed,
          glass,
          shutters,
          amps,
        }) => ({
          tick,
          revision,
          placed,
          poses: parts.map((part) => numericPose(tiles[part])),
          print,
          transmitted: glass.transmitted,
          aperture: shutters.reading,
          amps,
          contacts: contacts.map((contact) => namedContact(contact, names)),
        }),
      ),
    deliveries: study.transfers().map((entry) => {
      if (entry.kind === "solved")
        return [entry.source, namedContact(entry.amount, names)];
      assert.equal(entry.kind, "contribution");
      assert.equal(entry.to, study.port);
      assert.ok(names.has(entry.amount.target.id));
      return [
        entry.interval.start.value,
        entry.interval.end.value,
        entry.source,
        names.get(entry.amount.target.id),
        entry.amount.x.unit,
        entry.amount.x.value,
      ];
    }),
    events: study.contactHistory().map(({ event, contact }) => {
      assert.ok(contact);
      return [event.tick.value, event.revision, namedContact(contact, names)];
    }),
  };
}
