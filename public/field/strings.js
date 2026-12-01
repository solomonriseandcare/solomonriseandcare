// Every word the field app shows (§10.12), in one place so a Solomon Islands Pijin
// translation can be added later as a second table without touching the screens.
// These are product labels, not website content, so they are not in the CMS (§10.12).
// Project names, check-ins, numbers and review comments come from the admin, not here.
//
// Plurals: a key whose value is {one, other} is chosen by the {count} variable. Pijin
// plurals differ from English, so the choice lives with the words, not in the code.

const en = {
  'app.name': 'SRCA Field',
  'app.opening': 'Opening…',
  'app.logo': 'SRCA',
  'app.skip': 'Skip to content',
  'nav.label': 'Field app',
  'nav.home': 'Home',
  'nav.projects': 'Projects',
  'sync.button': 'Sync now',
  'sync.buttonWaiting': { one: 'Sync now. 1 post waiting', other: 'Sync now. {count} posts waiting' },

  // §10.8 banner
  'count.posts': { one: '1 post', other: '{count} posts' },
  'count.photos': { one: '1 photo', other: '{count} photos' },
  'count.and': '{a} and {b}',
  'banner.offline': 'Offline · {saved} saved on this phone',
  'banner.offlineEmpty': 'Offline. New posts save on this phone.',
  'banner.sending': 'Sending…',
  'banner.sendingPhoto': 'Sending… photo {n} of {total}',
  'banner.wifi': { one: '1 photo waiting for Wi-Fi', other: '{count} photos waiting for Wi-Fi' },
  'banner.retrying': 'Couldn’t reach SRCA. Trying again in {wait}.',
  'banner.retryingSoon': 'Couldn’t reach SRCA. Trying again soon.',
  'banner.signedOut': 'Sign in to send your saved posts',
  'banner.forbidden': 'This account can’t send field posts. Ask SRCA for field access.',
  'banner.done': 'All sent · Last synced {time}',
  'banner.waiting': '{saved} waiting to send',
  'banner.errors': { one: '1 item couldn’t send. Contact support', other: '{count} items couldn’t send. Contact support' },
  'banner.sendNow': 'Send now',
  'banner.syncNow': 'Sync now',
  'banner.signIn': 'Sign in',
  'wait.minutes': { one: '1 min', other: '{count} min' },

  // Screen 1: Home
  'home.title': 'Welcome, {name}!',
  'home.titleNoName': 'Welcome!',
  'home.signOut': 'Sign out',
  'home.yourProjects': 'Your projects',
  'home.noProjects': 'No projects yet. Ask SRCA to add you to a project.',
  'home.nextUpdates': 'Next updates',
  'home.nothingDue': 'Nothing is due in the next {days} days.',
  'home.somethingElse': '+ Something else',
  'home.wifiOnly': 'Send photos on Wi-Fi only',
  'home.install': 'Install app',
  'home.persist': 'Install the app so your saved posts stay safe',
  'home.dismiss': 'OK',
  'home.lastSynced': 'Last synced {time}',
  'home.neverSynced': 'Not synced yet',
  'storage.low': 'Phone storage is low. Send your posts soon.',
  'storage.full': 'Phone storage is almost full, so new photos can’t be added. You can still write notes. Send your saved posts, then free up space on the phone.',
  'picker.title': 'Which project is this update for?',
  'picker.cancel': 'Cancel',

  // Check-ins and requirements (§10.2)
  'checkin.todo': 'To do',
  'checkin.waiting': 'Waiting',
  'checkin.done': 'Approved',
  'checkin.inProject': '{checkin} ({project})',
  'req.photoIcon': { one: '📷 ×1', other: '📷 ×{count}' },
  'req.reportIcon': '✎ report',
  'req.numberIcon': '🔢 {label}',
  'req.photos': { one: '📷 1 photo ({added} added)', other: '📷 {count} photos ({added} added)' },
  'req.report': '✎ Written report ({state})',
  'req.reportNeeded': 'needed',
  'req.reportAdded': 'added',
  'req.met': 'done',
  'req.missing': 'missing',
  'req.sharedNumber': '{label}: see above',
  'due.overdue': { one: 'Overdue 1 day', other: 'Overdue {count} days' },
  'due.today': 'Due today',
  'due.tomorrow': 'Due tomorrow',
  'due.day': 'Due {day}',
  'due.since': 'Due since {day}',
  'due.inDays': { one: 'In 1 day', other: 'In {count} days' },

  // Screen 2: Projects
  'projects.title': 'Projects',
  'projects.search': 'Search projects',
  'projects.noMatch': 'No projects match “{q}”.',
  'progress.completion': '{pct}% complete',
  'progress.onSchedule': 'On schedule {pct}%',
  'progress.aria': '{label}. {waiting}% more waiting for review.',
  'progress.noneCompletion': 'No completion check-ins yet',
  'progress.noneOnSchedule': 'No check-ins sent yet',
  'projects.next': 'Next: {name} · {due}',
  'projects.nextNone': 'Nothing due soon',
  'project.area': 'Area: {area}',
  'project.business': 'Business',

  // Screen 3: Project
  'project.addPhoto': 'Add photo',
  'project.write': 'Write',
  'project.missing': 'This project isn’t on your list any more.',
  'project.toHome': 'Go to Home',
  'map.label': 'Map of the project area, marked with a star',
  'map.labelWithMe': 'Map of the project area, marked with a star. The dot is you.',
  'map.distance': 'You’re about {km} km from the project area.',
  'map.distanceNear': 'You’re in the project area.',
  'map.noArea': 'This project has no map location yet.',
  'project.nextUp': 'Next up',
  'project.nothingDue': 'Nothing due right now.',
  'project.somethingElse': '+ Something else',
  'project.entryType': 'Type of update',
  'project.pillar': 'Pillar: {name}',
  'type.visit': 'Visit',
  'type.people_served': 'People served',
  'type.business_metrics': 'Business numbers',
  'type.story': 'Story',
  'pillar.education': 'Education',
  'pillar.basic_needs': 'Basic human needs',
  'pillar.jobs': 'Job creation',
  'project.numbers': 'Numbers',
  'number.invalid': 'Write a number, like 24.',
  'draft.title': 'Your update',
  'draft.photos': 'Photos',
  'draft.photo': 'Photo {n}, {size}',
  'draft.removePhoto': 'Remove photo {n}',
  'draft.consentFor': 'Who is in photo {n}: {chip}',
  'chip.noPeople': 'No people',
  'chip.people': { one: '1 person · consent ✓', other: '{count} people · consent ✓' },
  'chip.internal': 'Internal only',
  'chip.ask': 'Who is in it?',
  'draft.note': 'Note',
  'draft.story': 'Story',
  'draft.noNote': 'No note yet. Tap Write to add one.',
  'draft.storyConsent': { one: 'Story consent: 1 person ✓', other: 'Story consent: {count} people ✓' },
  'draft.storyInternal': 'Story: internal only',
  'location.finding': 'Finding your location…',
  'location.saved': 'Location saved ±{m} m',
  'location.none': 'No location, and that’s OK',
  'date.label': 'Date',
  'date.today': 'Today',
  'date.change': 'Date: {date}. Change the date',
  'post.button': 'Post',
  'post.saved': 'Saved on this phone. It will send when there’s signal.',
  'post.empty': 'Add a photo, a number or a note first, or tick a check-in.',
  'post.problems': 'Before you post:',
  'post.needsNumber': '{name} needs a number: {metric}',
  'post.needsPhotos': { one: '{name} needs 1 more photo', other: '{name} needs {count} more photos' },
  'post.needsReport': '{name} needs a written report',
  'post.badNumber': '{metric} must be a number, like 24.',
  'post.badWhole': '{metric} must be a whole number, like 24.',
  'post.badPercent': '{metric} must be a number from 0 to 100.',
  'post.untick': 'Untick it',
  'post.needsStoryConsent': 'This story needs the consent of the person it is about, or keep it internal.',
  'post.storyConsent': 'Record consent',
  'post.otherUser': 'Someone else is now signed in on this phone. This post stays as a draft for the person who wrote it.',
  'post.failed': 'This post couldn’t be saved on the phone. Free up some space and try again.',
  'revision.banner': 'Fixing your post from {date}. Change what the reviewer asked for, then post again.',
  'revision.stop': 'Stop fixing',

  // Recent posts and statuses (§10.8)
  'recent.title': 'Your recent posts',
  'recent.none': 'Nothing posted yet.',
  'recent.summary': '{type} · {date}',
  'recent.checkins': 'For: {names}',
  'recent.photoState': 'Photo {n}: {state}',
  'recent.needsChanges': 'Needs changes: {comment}',
  'recent.fix': 'Fix and resend',
  'recent.retry': 'Try again',
  'status.saved': 'Saved on phone',
  'status.sending': 'Sending',
  'status.pending_review': 'Sent · waiting for review',
  'status.approved': 'Approved',
  'status.needs_changes': 'Needs changes',
  'status.rejected': 'Not used',
  'status.withdrawn': 'Not used',
  'status.error': 'Couldn’t send. Contact support',
  'status.conflict': 'Sent · an editor will compare both versions',
  'photo.waiting': 'Waiting',
  'photo.uploading': 'Uploading',
  'photo.held_wifi': 'Waiting for Wi-Fi',
  'photo.sent': 'Sent',
  'photo.error': 'Couldn’t send',

  // Photo and consent sheet (§10.3)
  'photo.preparing': 'Preparing photo…',
  'photo.tooBig': 'This photo is too big (over 25 MB). Take it again at a smaller size.',
  'photo.failed': 'This photo couldn’t be opened. Try taking it again.',
  'consent.question': 'Are there people you could recognise in this photo?',
  'consent.noPeople': 'No people',
  'consent.yes': 'Yes',
  'consent.peopleTitle': 'Who agreed?',
  'consent.storyTitle': 'Who is this story about?',
  'consent.person': 'Person {n}',
  'consent.kind': 'Adult or child?',
  'consent.adult': 'Adult',
  'consent.child': 'Child',
  'consent.name': 'Their name',
  'consent.guardianName': 'Parent or guardian’s name',
  'consent.childName': 'Child’s name (if they want it recorded)',
  'consent.nameMissing': 'Write the name of the person who agreed.',
  'consent.agreed': 'What did they agree to?',
  'consent.allowsPhoto': 'Show this photo publicly',
  'consent.allowsStory': 'Share their story',
  'consent.allowsName': 'Show their name',
  'consent.agreedMissing': 'Tick what they agreed to. If they said no, choose “Keep this photo internal” below.',
  'consent.agreedMissingStory': 'Tick what they agreed to. If they said no, choose “Keep this story internal” below.',
  'consent.how': 'How did they agree?',
  'consent.told': 'They told me',
  'consent.paper': 'Signed paper form',
  'consent.howMissing': 'Choose how they agreed.',
  'consent.addPerson': '+ Add another person',
  'consent.removePerson': 'Remove person {n}',
  'consent.save': 'Save',
  'consent.keepInternal': 'Keep this photo internal',
  'consent.keepStoryInternal': 'Keep this story internal',
  'consent.internalHelp': 'If anyone said no, or you’re not sure, keep it internal. It is kept for SRCA’s records and never shown publicly.',
  'consent.back': 'Back',
  'consent.removePhoto': 'Remove this photo',

  // Write sheet
  'write.noteTitle': 'Write a note',
  'write.storyTitle': 'Write the story',
  'write.noteLabel': 'Note',
  'write.storyLabel': 'Story',
  'write.counter': '{count} of {max} characters',
  'write.save': 'Save',
  'write.cancel': 'Cancel',

  // Signing in and out (§10.10)
  'signout.title': 'Sign out?',
  'signout.waiting': {
    one: '1 post hasn’t been sent. If you sign out, it stays on this phone and sends next time you sign in.',
    other: '{count} posts haven’t been sent. If you sign out, they stay on this phone and send next time you sign in.',
  },
  'signout.confirm': 'Sign out',
  'signout.cancel': 'Stay signed in',
  'gate.signedOut': 'You’re signed out',
  'gate.signIn': 'Sign in',
  'gate.offlineFirst': 'Connect to the internet to sign in the first time. After that the app works without signal.',
  'gate.forbidden': 'This account can’t use the field app. Ask an SRCA admin for field access.',
  'gate.signOut': 'Sign out',

  // Wi-Fi only (§10.7 rule 6)
  'wifi.title': 'Use mobile data?',
  'wifi.question': { one: 'Send 1 photo ({size}) using mobile data?', other: 'Send {count} photos ({size}) using mobile data?' },
  'wifi.yes': 'Send now',
  'wifi.no': 'Wait for Wi-Fi',

  // Updates (§10.11)
  'update.ready': 'Update ready, tap to reload',

  'size.kb': '{n} KB',
  'size.mb': '{n} MB',
  'close': 'Close',
};

const tables = { en };
let lang = 'en';

/** Switch language (only 'en' exists in version 1.0). */
export function setLanguage(code) {
  if (tables[code]) lang = code;
}

/** The current language, for Intl date and number formats. */
export const language = () => lang;

/**
 * The string for `key`, with `{name}` tokens filled from `vars`.
 * Unknown keys return the key itself, so a missing string is visible in testing
 * instead of an empty button.
 */
export function t(key, vars = {}) {
  let s = tables[lang][key] ?? tables.en[key];
  if (s === undefined) return key;
  if (typeof s === 'object') s = vars.count === 1 ? s.one : s.other;
  return s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
}
