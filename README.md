# BuckMed

A medication tracker for pets and people, shared by everyone who cares for them.

![BuckMed logo, a cartoon dog dressed as a nurse, next to the daily checklist and the medication list](docs/buckmed.webp)

I looked after my dog Buck's medicine, but my mom was usually the one who took him to the vet. At every visit she had to say what he was taking, and at what times.

With BuckMed she had the answer in her hands, and three of us in the family shared the same list.

Using it changed it. Some new medicines came with very specific schedules, so little by little I reworked how the app records them.

The interface is in Portuguese. The screens above show sample data, and the diet tab in them is not in this repository yet.

## What it does

- **Shared checklist.** When one person marks a dose as given, everyone in the group sees it right away.
- **Two kinds of schedule.** Fixed times, such as 8 am and 8 pm, or intervals, such as every 6 hours.
- **More than one patient.** Pets and people in the same group.
- **Reminders.** Push notifications on the phones of the people in the group.
- **Invites.** By link, valid for 48 hours and for one person, or by e-mail.

## How it is built

| Part | Choice |
|---|---|
| App | Next.js, React, TypeScript, Tailwind CSS |
| Sign-in, database, notifications | Firebase Authentication, Cloud Firestore, Cloud Messaging |
| Scheduled reminders | Cloud Functions, or `scripts/cron.ts` on your own server |

## Who can see what

Health data stays inside the care group.

- `care_groups/{id}` is the only place that says who belongs to a group. Nothing a person writes in their own profile gives access.
- The rules in [`firestore.rules`](firestore.rules) check that membership on every read and write, and a record can't be moved to another group.
- Joining and removing people happens on the server, which checks the invite first. An e-mail invite only works after the address is confirmed.
- Every API route asks for a signed-in member of the group, or for the scheduler's secret.

## Run it

You need Node.js 20 or later and a Firebase project with Authentication and Firestore turned on.

```bash
npm install
cp .env.example .env.local   # then fill it in
npm run dev
```

The notification worker, `public/firebase-messaging-sw.js`, has its own copy of the Firebase web settings. Replace them with yours.

Publish the database rules before using the app with real data:

```bash
npx firebase-tools deploy --only firestore --project <your-project-id>
```

For reminders, run `npm run cron` next to the app, or deploy the function in `functions/`.
