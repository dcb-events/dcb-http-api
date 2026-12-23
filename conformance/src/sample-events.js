// Events to try a client with. Besides ordinary ones, they include each kind a
// client has to cope with: other content types, binary data, broken JSON.

const json = (type, tags, data, more) => ({ type, tags, data: JSON.stringify(data), ...more });

export const sampleEvents = [
  json('CourseDefined', ['course:c1'], { courseId: 'c1', title: 'Event Sourcing', capacity: 10 }),
  json('CourseDefined', ['course:c2'], { courseId: 'c2', title: 'Domain Modelling', capacity: 2 }),
  json('StudentRegistered', ['student:s1'], { studentId: 's1', name: 'Ada' }),
  json('StudentRegistered', ['student:s2'], { studentId: 's2', name: 'Grace' }),
  json('StudentSubscribedToCourse', ['course:c1', 'student:s1'], { courseId: 'c1', studentId: 's1' }),
  json(
    'StudentSubscribedToCourse',
    ['course:c1', 'student:s2'],
    { courseId: 'c1', studentId: 's2' },
    { id: '0b9f6c1e-3d52-4c0e-9a57-5f1f0a7f2d11', metadata: { correlationId: 'import-42' } },
  ),
  json('CourseCapacityChanged', ['course:c1'], { courseId: 'c1', capacity: 12 }),
  { type: 'CourseNoteAdded', tags: ['course:c2'], data: '# Room\n\nMoved to *B 12*.', contentType: 'text/markdown' },
  // The first bytes of a PNG file
  { type: 'CourseImageUploaded', tags: ['course:c2'], dataBase64: 'iVBORw0KGgo=', contentType: 'image/png' },
  { type: 'LegacyEventImported', tags: [], data: '{ not quite JSON' },
];
