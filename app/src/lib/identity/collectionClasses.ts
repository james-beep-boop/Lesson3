type CollectionClass =
  | { kind: 'local' | 'reference' }
  | { kind: 'shared'; origin: boolean; parentKeys?: readonly string[] }

// Every collection in the built Payload config needs an explicit decision here.
// A shared collection with parentKeys also carries the ordered lineageKeys field.
export const collectionClasses = {
  users: { kind: 'shared', origin: true },
  'lesson-plans': { kind: 'shared', origin: false },
  'lesson-bundle-versions': {
    kind: 'shared',
    origin: true,
    parentKeys: ['sourceVersionKey', 'mergedFromKey'],
  },
  decks: { kind: 'shared', origin: false },
  'deck-versions': { kind: 'shared', origin: true, parentKeys: ['sourceVersionKey'] },
  'supporting-files': { kind: 'shared', origin: true },
  messages: { kind: 'shared', origin: true },
  'discussion-topics': { kind: 'shared', origin: true },
  'discussion-replies': { kind: 'shared', origin: true },
  favorites: { kind: 'local' },
  'editing-access-requests': { kind: 'local' },
  'edit-recovery': { kind: 'local' },
  'backup-jobs': { kind: 'local' },
  'discussion-participation': { kind: 'local' },
  'feedback-notes': { kind: 'local' },
  'usage-counts': { kind: 'local' },
  'usage-seen': { kind: 'local' },
  'classroom-keys': { kind: 'local' },
  'payload-kv': { kind: 'local' },
  'payload-jobs': { kind: 'local' },
  'payload-locked-documents': { kind: 'local' },
  'payload-preferences': { kind: 'local' },
  'payload-migrations': { kind: 'local' },
  subjects: { kind: 'reference' },
  'subject-grades': { kind: 'reference' },
} as const satisfies Record<string, CollectionClass>
