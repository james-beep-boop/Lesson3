# Operations manual

This manual has two parts.

- **Part 1 is for the school technician**. It covers school setup, updates, backups and recovery.
- **Part 2 is the technical reference for the ARES operator**: how each script works, the developer's
  own server, monitoring, email and going public.

To install the program, use **DEPLOYMENT.md** in the
installation folder ([online copy](https://github.com/james-beep-boop/Lesson3/blob/main/docs/LOCAL-SERVER-DEPLOYMENT.md)).
Its "Words used in this manual" section explains terms such as *terminal*, *installation folder* and
*`.env` file*. After installation, follow [Set up a new school](#set-up-a-new-school).

---

# Part 1 — For the school technician

You can do most jobs in a browser on a phone or computer connected to the school Wi-Fi.
Use the school's Content Manager address. Sign in as a Site administrator for jobs in Manage.
Some servers do not show the update and backup buttons. See
[If you do not see the update or backup buttons](#if-you-do-not-see-the-update-or-backup-buttons).

Run every command in a terminal on the server from the installation folder, with the same server
login you used to install. The examples use `/srv/content-manager`. If you installed Content Manager
in another safe folder, use that folder instead. **If a command shows an error, stop and keep the
exact message.** An unfinished restore or update has its own steps to carry on, described below.

The server must run **Ubuntu 24.04 or later** with **Docker Compose 2.24 or newer**. To see the
Compose version, run `docker compose version`. The installer, the updater and the go-back script check
this first. If the server is older, they stop with a message and change nothing.

Keep these three things apart:

- the **Content Manager sign-in password** — what people type in the browser;
- the **backup password** — on the school's recovery sheet; it unlocks the backups;
- the **secrets in `.env`** — used by the program itself. Never change them, and never copy them to
  another school.

| What you need to do | Go to |
| --- | --- |
| Set up a school | [Set up a new school](#set-up-a-new-school) |
| Find out about a newer version, and get its files | [Keep an Offline school up to date](#keep-an-offline-school-up-to-date) |
| Install a newer version | [Update Content Manager](#update-content-manager) |
| Back up the school | [Set up backups](#school-setup-password-locked-recovery-key) or [Make a backup now](#routine-backup) |
| Check that a backup can be restored | [Check a backup](#check-a-backup) |
| Put back lost or damaged data | [Recover lost data](#recover-lost-data) |
| Return to the previous version after an update | [Go back to the previous version](#go-back-to-the-previous-version) |
| Prepare a disk backup folder on an older server | [After a program update](#upgrading-an-older-backup-arrangement) |
| Recover when nobody can sign in as an administrator | **Recover an administrator without email** in **DEPLOYMENT.md**, in the installation folder ([online copy](https://github.com/james-beep-boop/Lesson3/blob/main/docs/LOCAL-SERVER-DEPLOYMENT.md#recover-an-administrator-without-email)) |
| Do these jobs when the browser buttons are missing | [If you do not see the update or backup buttons](#if-you-do-not-see-the-update-or-backup-buttons) |

## Mark a version approved by the curation committee

Only a Site administrator can add or remove this mark. The school decides when to use it.
Content Manager cannot check the committee's approval.

1. Choose **Make Official** on an edited lesson plan or presentation.
2. Tick **Approved by the curation committee** only if SeaVuria's curation committee has approved
   this version.
3. If you have it, enter the **Decision date or number**.
4. Choose **Make Official**. The approval label appears beside **Official**.

To add the mark later, open the Official version and choose **Add curation approval**.
To take the mark off, choose **Remove curation approval** and confirm. The same version stays Official.

Making an edited version Official without the mark changes what teachers see in Content Manager only.
Classroom Navigator will start using the mark after a later update.
Until then, it shows its own copy of the ARES lessons.

## If you do not see the update or backup buttons

The update box and the backup buttons show only on a server set up for **browser control**. Two
settings in the server's `.env` file turn it on. ARES school servers have both on. A server
installed another way may have one or both off.

**The update box** needs `UPDATE_BROWSER_CONTROL=1`.

- **On:** Manage shows **Update Content Manager**, with the **Open update** button.
- **Off or missing:** Manage has no **Update Content Manager** box. Follow **Update from the
  terminal** in **DEPLOYMENT.md**, in the installation folder
  ([online copy](https://github.com/james-beep-boop/Lesson3/blob/main/docs/LOCAL-SERVER-DEPLOYMENT.md#update-from-the-terminal)).

**The backup buttons** need `BACKUP_BROWSER_CONTROL=1`.

- **On:** **Manage → Backups** shows **Set up backups**, **Choose a backup**, and **Back up to USB**
  or **Back up now**. The Backups step of **Set up this school** shows **Set up a USB backup**.
- **Off or missing:** **Manage → Backups** still shows the state of each backup, but has no buttons.
  It says "This page reports status only; it cannot start a backup or restore data." Use the terminal
  steps in this guide to [set up backups](#in-a-terminal), [make a backup](#routine-backup),
  [check a backup](#check-a-backup) or [restore one](#restore-from-the-terminal).

Do not change these settings yourself. The buttons also need programs that run on the server. To
have them turned on, contact ARES at MarkK@AresEducation.org.

## Set up a new school

Bring the school's **ARES school code** and the newest teaching materials ZIP on a USB stick or
phone. If you need the code or ZIP, contact ARES at MarkK@AresEducation.org. If you have a list of
teachers to add, bring their names and email addresses, typed out or as a CSV or Excel file. You can
also add teachers later.

Connect to the school Wi-Fi and open Content Manager at the address teachers will use, for example
http://ares.local:3001, not localhost on the server itself. Setup saves that address as the
**School address for teachers**. Sign-in sheets and reset links show it. You can change it later
in **Manage → School name and features**. Follow these steps.

1. **School**. On the first visit, **Set up this school** opens. Choose **Offline school setup** if
   the school has no internet, or has it only now and then. Choose **Online school setup** if it has
   its own internet connection. Then enter the school name and ARES school code. Enter your name and
   email address for the first Site administrator. Enter the same password twice. Choose **Set up
   this school**. The **Teaching materials** step opens.
2. **Teaching materials**. Tick the sources you want. The screen lists teaching materials already
   on the server and any ZIPs placed there for setup. To use a USB stick, plug it into the computer
   you are using for setup. Use **Choose a ZIP on this phone or computer** to pick the file from the
   phone, computer or stick. Keep the page open while it sends the ZIP. Choose **See what this school
   will get**. Check the list, then choose **Use these**. Enter your password if asked.
3. **Teachers**. Type each teacher's first name, last name and email, or choose a CSV or Excel file.
   Put First name, Last name, Email and, if you like, Password in that order. A heading row is optional.
   Choose **Add people** and print their sign-in sheet. Check that the address on the sheet is the one
   teachers open on the school Wi-Fi. Choose **Continue to backups** or **Skip teachers**.
4. **Backups**. Check where the server keeps its copies. If you see **Set up a USB backup**,
   follow [Set up backups](#school-setup-password-locked-recovery-key) from here.
   Choose **Finish setup** when you are ready.
5. **Done**. Check the school name, code, installation ID and backup status. Choose **Go to
   Manage** to finish the remaining **Getting started** steps.
6. **Classroom Navigator**. If the school uses Classroom Navigator, stay signed in, open the admin
   page in Classroom Navigator, and press **Connect to Content Manager**. **Manage → School name and
   features** then shows when the school key was made.

You can use Content Manager while the server works. As a Site Administrator, look at the top of
**Manage** to check the import. When the server starts preparing files, the box shows how many
are done and the percentage. The box goes away when the files are ready. If you see a problem,
read the message and choose **Open school setup**. If the import failed, check the ZIPs and try
again. If some files could not be prepared, try downloading those files from **Lessons**.
When preparation has ended, choose **Dismiss warning on this browser** to close the warning.

To add more later, open **Manage → Upload lesson plans, presentations and documents**. On a phone,
connect to the school Wi-Fi and choose the ZIP saved on the phone. To load a whole grade, choose
one ZIP up to 4 GB. Choose **Upload and review**. Keep the page open while it sends the file.
Review the list and choose **Import**. The report shows what was saved.

**This server was set up before** means these records belong to a school set up on another
machine. If this is that school, sign in as its Site administrator and choose **Keep everything**.
If it is a different school, follow [Prepare a machine for another school](#preparing-a-machine-for-another-school--give-it-its-own-installation-id).

## How backups work

The program makes a **locked (encrypted) copy** of everything: lesson plans and all their
versions, accounts, roles, messages and drafts. It saves that copy in up to two places:

- **On the server's own disk** (normally the folder `/var/lib/lesson3-backups`). This copy helps after
  a mistake, such as a bad update or a deleted lesson. **It is lost if the disk breaks, the server is
  stolen or burned, or the server is wiped and reinstalled.**
- **On the school's USB backup drive** (or, for some schools, an online store). Leave the drive plugged
  in so the next backup reaches it. When someone can, take it to another building, and plug it back
  in when it returns. A copy kept away from the server can survive if the server is stolen or damaged.

An Online school can also keep a copy at Kenya Lessons. In **Manage → Backups**, choose **Also back up to
kenyalessons.org (off-site)**. You need a one-time code from ARES. This copy leaves out teachers' Notes for
later, because they can contain learners' names.

Each place keeps several copies. The server keeps up to four regular copies. It keeps the latest
daily, weekly and monthly copies, plus one older copy from the last six months. It also keeps the
latest copy made before a program update.

The USB drive or online store keeps up to 14 regular copies. It keeps the latest seven daily, three
weekly and three monthly copies, plus one older copy from the last six months. It also keeps copies
made before program updates for 90 days. The program deletes older copies automatically after a
successful backup to that place.

Once the school has set up backups, each new backup can be opened by two keys: ARES's own key, and
the **school's recovery key**, which is locked with the backup password on the recovery sheet. The
locked school key is saved beside the backups as `school-recovery-key.age`.

### Classroom Navigator's backups
<a id="classroom-navigators-backups"></a>

Classroom Navigator makes its own backup file on the same server. After each of our backups, and once
an hour while the server is on, Content Manager looks for a new one. It locks the file with the same
keys as our backups and saves it in a folder named `navigator`, on the server's disk and on the USB
drive. One USB drive and one backup password then cover both programs. The newest seven copies are kept
in each place.

Beside each copy is a small file with the same name and `.sha256` at the end. It holds the copy's checksum.
On every run, Content Manager uses it to check the copy of Classroom Navigator's newest backup. If that
copy is damaged, or has no `.sha256` file, Content Manager makes it again from Classroom Navigator's file.
If it cannot, it keeps the old copy and reports the problem. Older copies are not checked again. Copies
made before this check was added may have no `.sha256` file.

The file holds learners' names and marks. It never goes to an online store.

**Manage → Backups** shows a line for each place, such as "Classroom Navigator: last copy …". There is
no line when Classroom Navigator is not on the server. If this copy fails, our own backup still counts.
Each line checks the age of that place's own copy. A disk copy older than 2 days asks for the ARES
technician. A USB copy older than `BACKUP_USB_MAX_AGE` (30 days by default) asks the operator to plug
in the backup drive. A USB line also says when the drive was not connected at the last try; that alone
does not make the copy overdue. The last-copy date stays visible in either case.

| The line says | What to do |
| --- | --- |
| Content Manager's backup can't read Classroom Navigator's backups. | The backup login is not yet in Classroom Navigator's group. This happens when Content Manager was installed first. Follow the steps under this table. |
| Classroom Navigator has not made a backup since … | It makes its backups at 13:00 and 23:30, and after the server starts if it missed one. Leave the server on at lunchtime. If the date stays old, check Classroom Navigator. |
| Classroom Navigator's last backup failed: … | The problem is in Classroom Navigator. The rest of the line is its own message. |
| Classroom Navigator's newest backup file is missing or damaged. | Wait for its next backup. If the line stays, check Classroom Navigator. |
| Classroom Navigator's backup could not be copied. | Open **Technical details** on the same page and read the reason. The copy is saved only on a disk in this server or on a USB drive, never on a shared network folder. |
| The server disk is nearly full, or the backup drive is nearly full. | Ask ARES at MarkK@AresEducation.org before you delete anything. |
| The copy on the server disk is from … | Ask the ARES technician. The disk copy is older than 2 days. |
| The copy on the USB drive is from … | Plug in the backup drive so a new copy can be saved there. |
| The USB drive was not connected at the last try, … | This can be normal while the drive is stored away. Check the copy date on the same line. |

**To let the backup read Classroom Navigator's files,** run the services script once more, from the
installation folder. Use the login that owns the backups:

```bash
cd /srv/content-manager
BACKUP_LOGIN=replace-with-desktop-login
sudo scripts/school/install-services.sh --navigator-access --backup-login "$BACKUP_LOGIN"
```

This only adds the login to the group `ares-backup`. It changes no service, so a service you turned off
stays off, and it is safe to run again. **What you should see:** a line that says the login can read
Classroom Navigator's backups. The next hourly backup uses the new group. If you start backups yourself
in a terminal, sign out and sign in again first. Then the line on **Manage → Backups** shows a new copy.

### Which key opens a backup

Open **Manage → Backups** and read the **School recovery key** line. It shows how the server locks
**new** backups now. It does not check the backups you already have. It says one of these:

| You see | What it means | What opens the new backups |
| --- | --- | --- |
| **Password-locked (set up …)** | The school has its own key, locked with the backup password. The date shows when the key was set up on this server. | `school-recovery-key.age` with the backup password from the recovery sheet. ARES's key also opens them. |
| **School recovery key configured** | The school has its own key, but this server has no record of locking it with a backup password. The matching private key should be kept away from the server. Under it, the page says **Recorded as kept in:** and the place, or **Where the private key is kept is not recorded.** | That private key. ARES's key also opens them. If nobody knows where the school's key is, contact ARES at MarkK@AresEducation.org. |
| **Recovery needs ARES** | The server has no school key set up. | Only ARES's key. Contact ARES at MarkK@AresEducation.org. To make a school key, follow [Set up backups](#school-setup-password-locked-recovery-key). |

**An older backup may need a different key.** If setup reused the school’s earlier key, the same
key and password open backups made with it before the setup date. A backup made with a different
school key needs the earlier school key, or ARES. Use [Check a backup](#check-a-backup) for the copy
you plan to restore.
If you are not sure which key to use, contact ARES at MarkK@AresEducation.org before you start.

**The key is not all you need.** Keep each backup file together with the `files/` folder from the same
backup place. New backups cannot be fully restored without that folder. For the full list, see
**Before you start** under [Restore from the terminal](#restore-from-the-terminal), or
[Restore in the browser](#restore-in-the-browser).

Each backup place is marked with this installation's identity. The program **refuses to write to a
place marked for another school**, so one school's drive cannot overwrite another's backups.

Set the backup and recovery limits in `.env`. Write each one as a number and a unit, such as
`12h`, `1d` or `1w`. `BACKUP_MAX_DATA_LOSS` sets the age limit for disk and online backups. It
uses one week unless the school sets a limit. The USB limit is `BACKUP_USB_MAX_AGE` (30 days unless set).
`RECOVERY_TARGET_TIME` is how soon the school should be working again. It shows "Not agreed" until set.

The school server checks for due backups five minutes after it starts and every hour. For the
first two hours, an old copy is shown in grey with its date. **Routine backups** says **Waiting
for the next backup** if a full week of records shows no backup that week. If the copy is still
too old after two hours, **Overdue** appears. If a backup fails, **Last attempt** shows it straight
away. In the first week of routine records, **Routine backups** shows the day records began.

## Set up backups
<a id="school-setup-password-locked-recovery-key"></a>

Do this once for each school. You can do it in the browser, from a phone or computer on the school
network, or in a terminal on the server. Both do the same steps with the same code.

### In the browser

If **Manage → Backups** has no **Set up backups** button, use [In a terminal](#in-a-terminal) below.
If teaching materials are being installed or uploaded, wait for that to finish. The **Set up
backups** button then becomes available.

**Set up backups**, **Back up now** (or **Back up to USB**) and **Choose a backup** are together at
the top of **Backups**. The last two buttons return when setup finishes or stops. While setup is
waiting for you, press **Cancel** to go back and clear the passwords from the page. Keep the page
open while setup runs and until you have copied or printed the recovery sheet.

1. Plug the school's USB drive into the server. Ubuntu opens (mounts) it by itself.
2. Sign in as a Site Administrator. Open **Manage → Backups** and press **Set up
   backups**, or press **Set up a USB backup** in the Backups step of **Set up this school**.
3. Choose the USB drive from the list, or **No USB drive yet: disk only**. If the drive is not in
   the list, plug it in again. If it still doesn't appear, sign in on the server's own screen once,
   then press **Look again**. If the server already sends backups to an online place, that choice
   reads **No USB drive: disk and online**. Choose a USB drive to use it instead. Press **Continue**.
4. The page shows a backup password of four words. **Write it on paper.** Press **I have written it
   down**, then type the password back from the paper. No key is made until it matches.
5. Press **Set up backups** and wait. Setup makes the school key, makes the first backup and checks
   it. This can take several minutes. Keep the page open.
6. The **recovery sheet** appears once. Press **Print recovery sheet**, or copy it onto paper. Keep it
   away from the server. The password is not saved anywhere, and the page cannot show it again.
   Closing the sheet always asks first, because the page cannot tell a printed sheet from a
   cancelled print. The sheet's restore steps first link the backup folder to
   `/tmp/lesson3-backups`, so a drive name with spaces still works.
7. On a school server, backups are then made automatically while the server is on. Where the backup
   time comes from this login's crontab (the ARES test server), the page offers **Backup time**. Weekly and
   monthly copies are made 10 and 20 minutes after it.

**If setup stops** (a power cut, or the phone was closed): open setup again. Type the **same**
password from your paper and press **Carry on**. It reuses the key it already made. A different
password never replaces the saved key. Until a key is made, setup offers the drive choice again, so
a drive it refused can be swapped for another one. If setup finished while the page was closed, the
page says so: type the password from your paper and press **Show recovery sheet** to see the sheet.
It does not need the USB drive for this. Setup counts as finished only when the receipt that
switches the school timer on is saved.

**After restoring this school onto another server**, setup may find the school's earlier backups on
its own USB drive. You can choose what to do before a new key is made.

- **Carry on with this school’s earlier key (recommended).** Type the backup password from the
  earlier recovery sheet. Setup checks the locked key on the drive against the keys used for the
  old backups. When they match, the same password opens both the earlier and the new backups.
- **Start again with a new key.** Choose a new backup password and write it down. Type it back, then
  type your sign-in password and press **Move old backups aside**. The old backup files, their
  locked key and installation marker go into a dated folder on the same drive. Keep the earlier
  sheet. If you need help opening one of those backups, contact ARES at MarkK@AresEducation.org.
- If setup stops during a move, keep the same drive plugged in. Open setup, type the new backup
  password from your paper and press **Carry on**.

If an older version stopped after saving a disk key, setup keeps that locked key as
`.school-recovery-key.age.before-recovery` in the disk backup folder when you choose how to carry on.
An update made before setup finished can leave a backup that only ARES can open. When setup
continues, it moves those disk backups into a dated folder on the server. If you need to restore
one of those copies, contact ARES at MarkK@AresEducation.org.

**What the messages mean:**

| You see | What to do |
| --- | --- |
| The ARES recovery key is missing. | Contact ARES at MarkK@AresEducation.org. The image has no `/etc/ares/lesson3-backup-recipient`. Nothing was made. |
| The disk backup folder is missing. | Make it once (below) and try again. |
| The server cannot write to this USB drive. | Check the drive (below), or use another drive. Drives formatted by Windows (FAT, exFAT, NTFS) work. |
| This USB drive holds the backups of another server. | Its `lesson3-backups` folder belongs to another installation. Use another drive. No key was made. |
| The backups on this USB drive use this school’s earlier recovery key. | Use the earlier recovery sheet, or choose **Start again with a new key** to keep the old backups in their own dated folder. |
| The server could not check which recovery keys these USB backups use. | Choose **Start again with a new key** to move the old backups aside. Keep the earlier sheet with those backups. |
| The locked school key is missing or unreadable, or the backups on this USB drive use a different ARES recovery key. | Setup explains which key it could not match. If the page offers **Start again with a new key**, it can move the old backups aside. If it cannot match either key, contact ARES at MarkK@AresEducation.org. Keep the drive and the earlier sheet. |
| The backups on this server’s disk use other recovery keys, or the installation marker is different or missing. | Keep the old backups and their locked key together. If the disk folder belongs to an earlier installation and there is no move button, follow [the manual steps for a reused folder](#backup-folder-another-installation). If the key is unclear, contact ARES at MarkK@AresEducation.org. |
| The saved backup setup belongs to an earlier installation. | Keep the earlier recovery key and ask your technician to check the saved setup before you try again. |
| This USB drive is nearly full. | Use another drive, or one with more free space. No key was made. |
| The first backup did not finish. | Leave the USB drive plugged in and press **Carry on**. Setup also stops here if the drive was unplugged before the first backup reached it. |
| A backup job is already running | Wait for it to finish, then try again. |

The browser route needs the browser jobs and backup login. ARES sets these up with the steps under
[Enable browser backups and the school timer](#enable-browser-backups-and-the-school-timer) in Part 2
of **OPS.md**, in the installation folder.
School first start prepares the parts that need root: it makes the disk backup folder
`/var/lib/lesson3-backups` for the backup login, and copies ARES's public recovery key from
`/etc/ares/lesson3-backup-recipient` into `.env` when that file exists. The school timer stays off
until setup has finished, so no backup is made before the school key exists. Setup never formats or
mounts a drive. It only lists drives Ubuntu has mounted under `/media/<login>` that are on a USB
disk and not on the server's main disk. A drive name may use letters, digits, spaces and `. _ + -`.

To check that the backup login can write to the drive, run this on the server as that login
(change the drive name):

```bash
touch /media/"$(id -un)"/DRIVE-NAME/.lesson3-write-test && rm /media/"$(id -un)"/DRIVE-NAME/.lesson3-write-test && echo writable
```

If the disk backup folder is missing on a server set up before this, run once:

```bash
sudo install -d -m 0700 -o BACKUP-LOGIN /var/lib/lesson3-backups
```

### In a terminal

**Before you start:**

1. The program is installed and working.
2. ARES's public recovery key is in `.env` as `BACKUP_AGE_RECIPIENT=age1…`.
3. The backup tools are installed. On Ubuntu 24.04:
   `sudo apt-get update && sudo apt-get install age rclone cron util-linux coreutils udisks2`.
4. The school's USB drive is plugged in and **mounted** (opened by Linux) as its own drive.
   Setup does not format or mount drives.
5. Wait for any teaching materials install or upload to finish.

**Run it** (with the same login that will own the backups):

```bash
cd /srv/content-manager
scripts/setup-school-backups.sh
```

**What it does and asks:**

1. It asks whether a USB drive is connected and, if so, the full path of the backup folder on it.
   If it finds this school's earlier recovery keys there, type `reuse` to use the earlier
   recovery sheet or `move` to move the old backups aside, when offered.
2. For a new key, it suggests a backup password of four random words, or lets you type your own
   of at least 12 characters (twice). **Write the password on paper.** Then type it back from the paper.
   It makes the school's recovery key and **locks it with the password**. The two copies must match first.
3. It saves the locked key beside the backups. If you chose `reuse`, it saves a copy of the earlier
   key on the new server.
4. It may ask for your `sudo` password to make the disk backup folder. The school timer runs
   backups as your login. On servers without that timer, setup installs the nightly schedule
   in `/etc/cron.d/lesson3-backups`.
5. It restarts the program once so it reads the new settings. This interrupts it for a moment.
6. It makes the first backup and checks it by restoring it into a test copy of the database, which it
   then deletes.
7. Only then does it show the **recovery sheet**: the school name, the installation ID, where the
   backups are, the backup password, and the three steps to recover. **Copy it onto paper and keep it
   away from the server.** The password is never saved in a file or log. It is not anyone's sign-in
   password.

**If setup stops** (a power cut, or an error you then fix): run the same command again and type the
**same** password. It skips the steps already done and reuses the key it already made. A wrong
password never replaces the saved key.

If the school already had a school key from an older, manual setup, this setup may make a **new** one.
Backups made before that still need the earlier school key or ARES. If the disk or online backup folder
uses other keys for its `files/` folder, keep it for those backups. Set `BACKUP_DISK_DIR` or
`BACKUP_RCLONE_REMOTE` to a fresh backup folder before running setup.

When setup has finished, **Manage → Backups** shows a line for each backup place and
**School recovery key: Password-locked (set up …)**.

The terminal and the browser keep the same checkpoints, so a setup started in one can be finished in
the other with the same password. On a school image the installation folder belongs to root, so
setup adds its changed settings as new lines at the end of `.env` (the last line of a setting is the
one used). It never rewrites the secrets already in the file.

## Make a backup now
<a id="routine-backup"></a>

The school timer checks five minutes after the server starts and once an hour while it is on.
It makes a daily backup if one is due today, a weekly copy after seven days, and a monthly copy
as soon as a new month starts. The ARES test server still runs its
scheduled backups from cron.

To take today's work away on a USB drive, plug in the school's drive. On the school network, sign
in as a Site Administrator and open **Manage → Backups**. Choose **Back up to USB**.
Wait until you see **Backup done. You can remove the drive now.** When no USB drive is set up,
**Back up now** writes to the server disk.

Before backups are set up there is no school key, so **Back up now** makes a backup that only ARES's
key opens. It goes to `before-setup` inside the disk backup folder (normally
`/var/lib/lesson3-backups/before-setup`), never to the folders setup uses, so setup can still add the
school key there. These backups are not in **Choose a backup**. ARES restores them from the terminal
if needed. Once setup has checked its first backup, the `before-setup` folder can be deleted.

If **Manage → Backups** has no buttons, use the terminal steps below.

1. If **this school's** USB drive is away, plug it in. It must be mounted in the same place as during
   setup.
2. Run `cd /srv/content-manager && scripts/backup-db.sh`.
3. Open **Manage → Backups**. Check the time of the newest **USB backup** as well as the
   **Disk backup**: a new disk copy does not mean the USB copy was updated.
4. When someone can, take the drive to another building. Keep the recovery sheet in a different place
   from the drive.

**What the messages mean:**

| You see | What it means | What to do |
| --- | --- | --- |
| `backup-db: OK` | Every connected place was backed up. | Nothing. |
| "USB backup drive is not connected" | The drive is away. The disk copy can still be made. | Nothing now, but bring the drive back before it is overdue (30 days unless your school set another limit). |
| "backup drive nearly full" or "disk nearly full" | There is not enough free space. The other place may still have been backed up. | Ask ARES at MarkK@AresEducation.org before deleting anything from the drive. |
| "belongs to another installation" (on **Manage → Backups**: "this place holds backups from another server or an earlier installation") | This drive or folder holds another installation's backups. Nothing was written to it. This also happens after you restore a backup from another server. | On **Manage → Backups**, press **Move old backups aside** beside that line and type your sign-in password. The old backups go into a folder with today's date on the same disk or drive. Nothing is deleted. Then make a new backup. If there is no button, or this is another school's drive, see [a reused backup folder](#backup-folder-another-installation). **Do not delete the marker file** to make the message go away. |
| Any other error | One place failed, even if the other worked. | Contact ARES at MarkK@AresEducation.org. Send the exact message. Do not change keys or reinstall. |

### A reused backup folder (after a database wipe or new install)
<a id="backup-folder-another-installation"></a>

The message "Backup folder … belongs to another installation" means that a backup folder already holds
backups from a different installation. The usual cause is a database that was wiped, or a server that was
reinstalled: the database gets a new installation ID, but the old backup folder is still there. Nothing was
written to or deleted from that folder. The message names the folder, the ID stored in it, this site's ID,
and the setting to change. It also happens after you restore a backup from another server on a server that
already had its own backups.

**With the button.** A Site administrator can do this in the browser, for the server disk and the USB drive:

1. Open **Manage → Backups**. Find the line **Disk last attempt** or **USB last attempt** that says the place
   holds backups from another server or an earlier installation. If it is the USB drive, plug the drive in.
2. Check that this is this school's own drive. If it is another school's drive, do not press the button. Take
   the drive out and use your own.
3. Press **Move old backups aside** and type your sign-in password. When it works, the page says "The old
   backups were moved aside."
4. Press **Back up now** (or **Back up to USB**). The new backup marks the place for this server.

The old backups are now in a folder with today's date, beside the backup folder:

- on the USB drive, for example `lesson3-backups-old-2026-12-28`;
- on the server disk of a school server, for example `/var/lib/lesson3-backups-old/2026-12-28`. The server
  keeps the folder `/var/lib/lesson3-backups-old` ready for this. It is normal that it is there and empty.

Everything in the old folder is kept, with its `.lesson3-installation` file and its `school-recovery-key.age`.
To restore one of these backups, use the terminal steps for a backup file and give the path in the old folder.
It needs the password or the ARES key that was in use when it was made. The old folder still takes up space,
and nothing removes it.

Before moving anything, the server checks the school key on disk against its saved fingerprint. Setup saves
the fingerprint after unlocking the key with the backup password. For an older setup, the backup job saves
the fingerprint the first time it finds a key that passes basic file checks. If the backup job finds damage,
**Manage → Backups** asks you to have the technician restore the key before running setup again.

The move puts the old files in the dated folder and clears the old backup records, including the Classroom
Navigator record. It moves the installation marker last, so a backup can use the folder only after the records
are clear. If the move stops just after the marker has moved, pressing the button again finishes the move.
Any backup made since then keeps its records.

If the move does not work, no backup is lost. The page says what to do:

| The page says | What to do |
| --- | --- |
| "The move stopped before it finished." | Press the button again. It carries on in the same folder. |
| "The backups there now are not the ones this page is about." | Another drive was plugged in, or the folder changed. Nothing was moved. Plug in the right drive, make a backup, and look at the page again. |
| "The school's backup key file is missing from the server disk." | If the key file is missing or damaged, copy this school's own `school-recovery-key.age` back into the disk backup folder from this school's USB backup drive or another known good copy. Then run [backup setup from a terminal](#in-a-terminal). If the key is already on disk and the setup receipt is missing or names a different key, see below. |
| "The server cannot move these backups by itself." | The backup folder is not on a disk in this server or a USB drive, or the server may not make a folder beside it. If it is the server disk, run the command below once and press the button again. If that does not help, do it by hand as described below. |

```bash
sudo install -d -m 0700 -o BACKUP-LOGIN /var/lib/lesson3-backups-old
```

If setup saved and configured the school key but stopped before saving its receipt, the button leaves the
school's disk key and the old backups in place. Resume setup with the same password. If setup refuses the
folder because it holds old backups, move those backups by hand and keep this school's key in the disk
backup folder so setup can use it.

If the move button is unavailable, move the backups by hand:

1. Keep the old backups. They are copies of the earlier database, and restoring them needs them. Do not
   delete them.
2. Choose one of these:
   - Use a new, empty folder: change `BACKUP_DISK_DIR` in `.env` for the disk copy, or
     `BACKUP_RCLONE_REMOTE` for the USB drive or online copy.
   - Or move the old backups out of the folder, together with its `.lesson3-installation` file, to a safe
     place. Use this option if setup stopped, so it can continue with the folder it already chose.
     Moving only the backups leaves the marker behind, and the refusal stays.
3. If setup stopped, open **Set up backups** again. Otherwise, run
   `cd /srv/content-manager && scripts/backup-db.sh` again.

Do not delete the `.lesson3-installation` file. It is what keeps the old folder's backups apart from this
school's, so a folder that still holds it is refused. The only time it moves is with the old backups, as in
step 2. A long folder name is shortened in the middle in the message; `.env` has the full name.

**To change the backup time on a server that uses this login's crontab** (the ARES test server), use
**Backup time** in browser setup, or `crontab -e`. **On a server that uses the root cron file**, open the
schedule with `sudo nano /etc/cron.d/lesson3-backups`. Each backup line starts with two numbers, the
minute and the hour (`0 2` means 02:00). Change them to a time when the server is on, keeping the
weekly and monthly lines a few minutes later than the daily one. Save and close; the schedule notices
the change by itself.

## After a program update
<a id="upgrading-an-older-backup-arrangement"></a>

A program update does **not** need a new school key or another run of setup. Keep the recovery key,
the backup drive and the schedule you already have. Follow the newest copy of this guide: after the
update, open **Manage → Installation status** and choose **Technician guide**. The file **OPS.md** in
the installation folder has the same steps.

Servers set up before the school-backup tools have no disk backup folder. After updating, their
backups carry on as before (to USB or online) and simply skip the disk copy; **Manage →
Backups** shows **Disk backup: None set up**. Choose one:

- **Keep both a disk copy and the USB or online copy** (recommended). Make the disk folder, using the
  same login that runs the backups:

  ```bash
  sudo install -d -m 0700 -o "$(id -u)" -g "$(id -g)" /var/lib/lesson3-backups
  ```

  and keep `BACKUP_DISK_DIR=/var/lib/lesson3-backups` in `.env` (or the folder you chose).
- **Keep only the USB or online copy:** nothing needs doing, but you can add the line
  `BACKUP_DISK_DIR=` (with nothing after `=`) to `.env` to say so. Leave `BACKUP_RCLONE_REMOTE` and the
  recovery keys as they are.

Then run `cd /srv/content-manager && scripts/backup-db.sh` and check each line in **Manage →
Backups**. The first backup moves old backup records into the new layout by itself. Until that first
backup, an old record can show as unknown. The backups themselves and their keys are not changed.

If the school later runs the new setup command, ask ARES at MarkK@AresEducation.org to check the
old schedule, so the same backup does not run twice each night.

If `scripts/setup-school-backups.sh` is missing, the program is older. Update the whole program; do not
copy single scripts into it.

## Keep an Offline school up to date

An Offline school has no internet, so its server cannot find out about a newer version by itself.
Keeping it up to date has four parts: check for a newer version, get the update files where there is
internet, get the teaching materials, then install the update.

### Check for a newer version

1. Connect your phone or computer to the school Wi-Fi. Sign in as a Site administrator.
2. Open **Manage → Update Content Manager**. You can also open the setup page and go to **Newer
   versions**.
3. Connect to the internet without closing the page. The check needs the internet, and the school
   Wi-Fi has none. On a phone, turn Wi-Fi off, so it uses its own mobile data. On a computer, change
   to a Wi-Fi network with internet, such as a phone's hotspot.
4. Choose **Check for newer versions from this phone or computer**. The check uses about 5 KB of
   data. It does not download the program or the teaching materials.
5. Read the answer:
   - **This server is up to date.** You do not need to do anything.
   - **A newer app version exists** (with its number and size). Get the update file below.
   - **Newer teaching materials exist** (with their date and size). Get the teaching materials below.
   - **This phone or computer couldn't reach the internet** or **Couldn't read the version list**.
     The check did not work. Try again another time, with mobile data or another internet
     connection.

Both of the newer answers can appear together. Some answers also say that the version list does not
show the newest app or teaching materials yet. Check again another time.

### Get the update file where there is internet

1. On a computer or phone with internet, open [https://github.com/james-beep-boop/Lesson3/releases/latest](https://github.com/james-beep-boop/Lesson3/releases/latest).
2. Open the newest release. Download the update file for your server type. Each release has two
   update files:
   - `lesson3-offline-update-vX.Y-amd64.tar` for most school servers, which have an Intel or AMD processor.
   - `lesson3-offline-update-vX.Y-arm64.tar` for a server with an ARM processor.

   `X.Y` is the version number, such as `1.21`.
3. The app does not show the server type. To find it, open a terminal on the server and run
   `uname -m`. If it prints `x86_64`, use the amd64 file. If it prints `aarch64`, use the arm64 file.
   If you are not sure, ask ARES at MarkK@AresEducation.org. If you pick the wrong file, the update
   stops and says the file is for a different processor type. The program does not change.
4. Download the two matching files from the same release. Their names are the update file's name
   with `.sha256` and `.sig` added at the end.
5. Keep all three files together, with their names unchanged. On a USB key, save them in the folder
   `ARES/lesson3-updates/`. On a phone, keep them together where you can find all three.

### Get the teaching materials

1. On a computer or phone with internet, open [https://kenyalessons.org/teaching-materials/](https://kenyalessons.org/teaching-materials/).
2. Download the newest teaching materials ZIP. Its date and size are in the check's answer.
3. Save the ZIP on your phone, or on a USB key that you plug into the computer you use.
4. Open **Manage → Upload lesson plans, presentations and documents**. On a phone, connect to the
   school Wi-Fi first. Choose the ZIP and then **Upload and review**. Keep the page open while the
   ZIP is sent.

The teaching materials are separate from the program update. Upload them on their own.

### Install the update

Follow [Update Content Manager](#update-content-manager). Use the update file and its two matching
files that you saved above.

## Update Content Manager

**If this server has version v1.33, v1.34, v1.35 or v1.36, do not use this page for the next update.**
The copy those versions keep for going back can be incomplete. An ARES technician updates the server
with the ARES update USB stick instead. From v1.37 on, use the steps below.

1. Ask teachers to save their work. Choose a quiet time. If teachers already have work on this
   server, make a USB backup first, every time. At a brand-new school with no work in it yet, update
   first, then set up backups.
2. Connect your phone or computer to the school's Wi-Fi. Sign in as a Site administrator.
3. Open **Manage → Update Content Manager** and choose **Open update**. You can also add
   `/update` to the end of the school's Content Manager address. Check the installed version and
   free space.
4. Choose where to get the update.
   - **USB key**. Keep the ARES update file and its `.sha256` and `.sig` files together in
     `ARES/lesson3-updates/` on the key. Plug it into the server. Tap **Look for updates**.
   - **Server image**. Tap **Look for updates** to see updates that ARES left on the server.
   - **Phone or computer**. Under **Send update files from this phone or computer**, choose the
     three matching ARES files, then tap **Send files**. If the upload pauses, tap **Resume
     upload**. The update file can be up to 2 GB.
   - **Internet**. Tap **Check the internet**. This fetches a small version file. Read the size
     before you tap **Download version**. The server downloads only the parts of the program it needs.
5. Tap **Update to…**. Wait for Content Manager to check the ARES signature. Read the steps, enter
   your sign-in password and tap **Start update**.
6. Leave the page open. Content Manager will be unavailable for a few minutes. Read the result on
   the page or under **Past updates**.

An update changes the program. To add new lessons, upload the teaching materials ZIP separately.

If **Update Content Manager** is missing from Manage, follow **Update from the terminal** in
**DEPLOYMENT.md** in the installation folder
([online copy](https://github.com/james-beep-boop/Lesson3/blob/main/docs/LOCAL-SERVER-DEPLOYMENT.md#update-from-the-terminal)).
For help getting browser updates to work, contact ARES at MarkK@AresEducation.org.

## Go back to the previous version

If the update did not start, check the result in **Update Content Manager**. It tells you if the
server went back by itself. If the job stopped before finishing, contact ARES at
MarkK@AresEducation.org with the message on the screen.

To go back on purpose, tap **Go back to version…** when it is available. Work saved since that
update will be lost. Read the date, enter your sign-in password, type **GO BACK** and tap **Go back**.
Keep the page open until Content Manager answers.

### Go back from the terminal

**If a new version does not start, Content Manager goes back by itself.** Just before an update, it
keeps a copy of everything to go back to. Only root (the server's administrator account) can read
that copy, so only an update run as root keeps one: run updates with `sudo`, as **Update from the
terminal** in **DEPLOYMENT.md**, in the installation folder, shows
([online copy](https://github.com/james-beep-boop/Lesson3/blob/main/docs/LOCAL-SERVER-DEPLOYMENT.md#update-from-the-terminal)). An update run without root says so; if its new version does not start, it stops
and asks you to contact ARES at MarkK@AresEducation.org. If the new version does not answer within
five minutes, it puts the previous version and that copy back. If the disk does not have room to go
back, the update stops before making changes. When the server goes back, look for this message.
*"Version X did not start, so Content Manager went back to version Y. Nothing was lost."*
Tell ARES at MarkK@AresEducation.org. You can keep using the school's lessons. You can try the
same update again later.

A new version is opened to teachers only once it answers. So going back by itself never removes
work: nobody could use the new version before then. That includes a new version that answers but
cannot be opened to teachers (for example, another program already uses its address): it goes back
by itself too. If the new version stops working after teachers can use it, contact ARES at
MarkK@AresEducation.org. The update stops without going back, because teachers may already have
saved work in it.

If going back also stops, for example after a power cut, the message asks you to contact ARES at
MarkK@AresEducation.org.
Nothing has been deleted. Run **the same update command again**: it carries on going back from where
it stopped. The same is true for a power cut during the update itself: run the same command again.
It carries on from what it already saved on the server, so it works even if the disk has filled up
since. If the power cut came just as it finished going back, running it again only says the update
went back. Run it once more to try the update again. If the previous version does not start within
a few minutes, the update stops. Contact ARES at MarkK@AresEducation.org. If the backup page says going back
"failed its check", contact ARES at MarkK@AresEducation.org. The page cannot undo that change.

If the server restarts while an update is running, it waits for the update to finish before it
opens Content Manager. If you start an update while the server is still starting, the update says
so: wait a few minutes and run it again.

An update, and going back, wait while a restore of a backup is unfinished or still running. The
message says so, and nothing is changed: let that restore finish, or finish or cancel it first (see
[Recover lost data](#recover-lost-data)). While an update or a go-back runs, a restore cannot start;
nor while one that a power cut stopped is still unfinished: finish it first with the same command.

**To go back on purpose** after an update that worked (for example, the new version has a problem the
school cannot work with), run:

```bash
cd /srv/content-manager && sudo ./go-back.sh
```

It changes nothing. It first checks there is room on the disk to go back (for the lesson plans and
for the attached files), and says so if there is not.
It shows the version it would go back to, the time of the update, and a warning:
**work saved since the update will be lost** (lesson plans, changes, files and accounts added or
changed after that time). If that is what you want, run:

```bash
cd /srv/content-manager && sudo ./go-back.sh --confirm GO-BACK
```

Going back is possible until the next update, and needs no internet and no backup password. It
says plainly when it cannot be done (no earlier version, or its program or copy is missing); then
nothing is changed. If it stops part-way (for example, a power cut), run the same command again.

If the server restarts in the middle of an update or of going back, Content Manager stays off and
the boot log says why, so no work is saved that going back would then lose. Run the same command
again; the program starts when it finishes.

## Check a backup
<a id="check-a-backup"></a>

A backup that has never been restored might not work. This check restores one backup into a **test
copy** of the database and checks it. It does **not** touch the school's live data.

You need the backup drive (or the disk backup folder) and the backup password from the recovery
sheet. On the school network, open **Manage → Backups** and press **Choose a backup**.
Pick a copy by its date and place. Press **Check a backup**, enter the backup password, and
press **Start check**. **This backup restores correctly** means the test copy passed and was removed.
Only check backups from the school's own backup folders and drives.

If **Manage → Backups** has no buttons, run this from the installation folder (change both paths to the real ones, and `BACKUP.dump.age` to
a real backup file name; do not rename the file):

```bash
AGE_IDENTITY=/media/lesson3-backup/lesson3-backups/school-recovery-key.age \
  scripts/restore-db.sh --local-file /media/lesson3-backup/lesson3-backups/daily/BACKUP.dump.age \
  --into lesson3_restore_check
```

Type the backup password when it asks. **What you should see:** `RESTORE DRILL PASSED` near the end.
Then delete the test copy:

```bash
docker compose exec -T postgres dropdb -U lesson3 lesson3_restore_check
```

Keep the backup file and the `files/` folder from the same backup place together. If you copy a
backup to another drive, copy that folder too. Older backups keep their supporting files inside
the backup file. To open the backup, use the locked key `school-recovery-key.age` and its password.
ARES's own key can also open the same backup. A backup made before the current school key was set up
needs a different key: see [Which key opens a backup](#which-key-opens-a-backup).
Never change `--into lesson3_restore_check` to the live database to "try" a recovery; use [Recover lost data](#recover-lost-data) instead.

Passing this check shows that this backup restores on this server. It does not change **Full
recovery: Not yet tested**, which needs a whole machine rebuilt from its backups.

## Recover lost data
<a id="recover-lost-data"></a>

Recovery **replaces everything** in Content Manager with the contents of one backup. Work saved
after that backup is lost. Agree the restore with the school's administrator first.

### Restore in the browser

Use a trusted school network and sign in as a Site Administrator. Have the backup password from
the recovery sheet ready. On a replacement server, create the first Site Administrator account
in **Set up this school**. Choose **Back to Manage**. You can restore before setting up backups
on that server.

If the backup is on the school's USB drive, plug it into the server and leave it connected. Keep
the `files/` folder and `school-recovery-key.age` with the backups on the drive. A backup made
before the current school key was set up needs a different key. See
[Which key opens a backup](#which-key-opens-a-backup).

1. Open **Manage → Backups** and select **Choose a backup**.
2. Pick the backup by its date and place. USB backups show the drive's name. Select
   **Restore this backup** and read the warning. Restoring from another server replaces the data
   and accounts on this server.
3. Enter the backup password. Type the date shown on the form. Select **Start restore**.
4. Keep the page open while the program checks the backup and restarts. The page checks again
   by itself. Sign in with an account and password from the date of the backup.
5. When the page says **The backup was restored**, open a lesson you know and check that it is
   back. Try downloading it as Word and PDF.
6. If the school uses Classroom Navigator, open **Manage → School name and features**. If it says
   there is no school key, open the admin page in Classroom Navigator and press **Connect to Content
   Manager**. Do the same after an undo. A key that was revoked never comes back with a backup.

If **This server was set up before** appears after a restart, sign in as the school's Site
Administrator and choose **Keep everything**.

The page shows **Undo available until** and the date. To put back the data you had before the
restore, select **Undo restore**, type **undo**, and select **Undo restore** again. Anything saved
since the restore will be lost from the live program. The server backs up that work before undoing.
After 30 days, a daily check removes the old copy the server kept aside. An undone restore also
keeps its replaced copy for 30 days.

You can choose another backup after a restore or undo finishes. You can undo the latest restore.
Earlier copies stay on the server until their own 30 days are up.

After a power cut, turn the server back on and open **Backups**. If the page offers **Finish the
restore**, select it and wait for the result. If the power went off before the backup was ready,
this clears the unfinished copy so you can try again. If the program was stopped for a swap, the
school server finishes that step as it starts. If the page stays unavailable, use the status and
resume steps under [Restore from the terminal](#restore-from-the-terminal).

### Restore from the terminal

It checks the backup in a separate database first, stops the application itself, and keeps the
previous database until you discard it, so the restore can be undone until then. Work saved
after the restore is lost if you undo it.

**Before you start**, check the date of the backup. If it was made before the current school key was
set up, you need the earlier school key, or ARES: see
[Which key opens a backup](#which-key-opens-a-backup). For a backup made since then, look at **School
recovery key** in **Manage → Backups**:

- **Password-locked (set up …)** — you need the backup drive with the backup file, its `files/`
  folder and `school-recovery-key.age`, and the password from the recovery sheet. Follow the steps
  below.
- **School recovery key configured** — you need the backup file and its `files/` folder, plus the
  matching private key on the machine where the restore will run (not on the Content Manager
  server), and a temporary copy of the database software running on that machine. That means a local
  Compose stack with `postgres` up, as in the restore drill in Part 2 of **OPS.md**, in the
  installation folder. The school keeps the unlocked
  key somewhere safe, away from the server, and it is not on the drive. The Backups page shows where
  it is kept, if that was recorded. The steps are under **Restore into the live database** in the same
  part of that file;
  ask ARES at MarkK@AresEducation.org for help if you need it.
- **Recovery needs ARES** — only ARES can open the backups made now. Contact ARES at MarkK@AresEducation.org.

**Steps** (from the installation folder, with the program left running; the script stops it at the
right moment):

1. Plug in the backup drive and find the backup you want in its `daily`, `weekly` or `monthly` folder.
   To list the backups on the USB drive or online copy, run
   `cd /srv/content-manager && scripts/restore-db.sh --list`. The date and time in the file name are
   when the backup was taken. Leave the backup in that folder. The script looks for `files/` next to
   the stream folder.
2. Run the command from the recovery sheet, with the real paths:

   ```bash
   AGE_IDENTITY=/path/to/school-recovery-key.age \
     scripts/restore-db.sh --local-file /path/to/daily/backup.dump.age --into lesson3 --force-prod
   ```

   Type the backup password when it asks.
3. The script first checks the backup thoroughly **without touching the live data**. If anything is
   wrong, it stops and nothing has changed.
4. It then shows exactly what it will do and asks you to **type the backup's date** (for example
   `2026-10-27`). This is your last chance to stop.
5. It stops the program, swaps in the restored data, keeps the old data aside, starts the program again
   and checks it.
6. **Check it yourself:** sign in, open a lesson you know, and download it as Word and as PDF. If it is
   right, record that you checked it:

   ```bash
   scripts/restore-db.sh --confirm
   ```

   If the school uses Classroom Navigator, also open **Manage → School name and features**. If it
   says there is no school key, open the admin page in Classroom Navigator and press **Connect to
   Content Manager**. Do the same after an undo.

7. Some days later, when the school is happy, delete the old data that was kept aside. It asks you to
   type the old database's name:

   ```bash
   scripts/restore-db.sh --discard-previous
   ```

**To undo** a recovery (until you run step 7): `scripts/restore-db.sh --undo`, then type `undo`. This
puts the old data back. **Anything saved since the recovery is lost by undoing**, although the script
makes a backup of it first.

**If the recovery was interrupted** (for example a power cut): run `scripts/restore-db.sh --status` to
see where it stopped, then `scripts/restore-db.sh --resume` to finish it safely. Only one recovery can
run at a time.

### Restore Classroom Navigator's backup
<a id="restore-classroom-navigators-backup"></a>

Restoring Content Manager never touches Classroom Navigator's data. To put back Classroom Navigator's
data, first unlock one of its files. Then follow Classroom Navigator's own restore steps.

1. Plug in the backup drive. Sign in on the server as the login that owns the backups.
2. Open the `navigator` folder on the drive (or in the disk backup folder, normally
   `/var/lib/lesson3-backups/navigator`). Pick a file that ends in `.age`. The date and time in its name
   are in UTC, three hours behind Kenya. You do not need the `.sha256` file beside it to restore.
3. Unlock the file into your home folder. Change `BACKUPS` and `FILE` to the real backup folder and file
   name:

   ```bash
   cd /srv/content-manager
   BACKUPS=/media/lesson3-backup/lesson3-backups
   FILE=navigator-20261227T100000Z.tar.gz.age
   bash scripts/lib/backup-password.sh unlock-navigator "$BACKUPS" "$FILE" "$HOME"
   ```

   Type the backup password when it asks. **What you should see:** `The file is ready:` and the file's
   place. If the password is wrong or the copy is damaged, it says so and saves nothing. Then check the
   password, or pick another file. If the power goes off during this step, delete any folder in your
   home folder whose name starts with `navigator-unlock`.

   If you want to check a copy without unlocking it, use the same `BACKUPS` and `FILE`:

   ```bash
   (cd "$BACKUPS/navigator" && sha256sum -c "$FILE.sha256")
   ```

   **What you should see:** the file name and `OK`. `FAILED` means the copy is damaged, or the power went
   off while it was being saved. Try another copy first. If there is no other, try to unlock this one:
   the unlock step checks the whole file and saves nothing if it is damaged. An older copy may have no
   `.sha256` file. You can still unlock it.
4. Follow Classroom Navigator's own restore steps with that `.tar.gz` file.
5. The unlocked file holds learners' names and marks. Delete it from your home folder when Classroom
   Navigator works again.

A copy made before the current school key was set up needs a different key: see
[Which key opens a backup](#which-key-opens-a-backup).

## Prepare a machine for another school
<a id="preparing-a-machine-for-another-school--give-it-its-own-installation-id"></a>

Start at **This server was set up before**. Use the school name on the page to check whose
records are on the server.

- **This is the same school.** Sign in as that school's Site administrator and choose **Keep
  everything**. The school keeps its records and installation ID.
- **This is a different school.** Choose **Start fresh**.
  Find the ARES school code for the school in the copy in the ARES school list or on that
  school's ARES server.
  Type that code and choose **Back up and start fresh**.
  After five wrong codes, wait 15 minutes before you try again.
  The server takes a backup first. It removes the old school's accounts, changes to teaching
  materials, drafts, discussions and messages. It keeps the ARES teaching materials.

When **Set up this school** opens, follow [Set up a new school](#set-up-a-new-school) with the new
school's name and code. In **Manage → Installation status**, check that the school code
is correct and the installation ID is different from the old school's.

If the copied-server screen is missing or **Start fresh** cannot finish, keep the copy off the
school network. Contact ARES at MarkK@AresEducation.org and share any error message.
For a different school, use a fresh installation on a new disk or another server.
Follow [Set up a new school](#set-up-a-new-school) and load the teaching materials ZIP.

---

# Part 2 — Technical reference (ARES operator)

The rest of this manual is the operator's reference. New school installations use the release bundle
described in DEPLOYMENT.md; the **Deploy** section below is specifically for the developer-managed Rock
source checkout. A Site administrator's browser login does not grant a server login.

## Reset the installation ID from the terminal

Use [Start fresh](#preparing-a-machine-for-another-school--give-it-its-own-installation-id) on a copied
school image when available. If that route is unavailable or cannot complete, keep the copy off the
school network and choose the case below.

- **The copy contains another school's records, or you are unsure.** Keep the old copy offline.
  Follow **Install on a new server** in **DEPLOYMENT.md** with a fresh disk or a separate server
  and a new database. Open Content Manager and follow [Set up a new school](#set-up-a-new-school).
  Import the ARES teaching materials ZIP during setup. In **Manage → Installation
  status**, check the new school code and a different installation ID.
- **The copy is from a database prepared with only ARES teaching materials.** Use the reset below
  on the new school's copy. Use a clean template prepared separately from any school in use, with
  no school accounts or other private records. The script assigns new IDs to the installation and
  its shared records. It leaves all record contents in place. Never run it on a school's own backup.

Stop the app first. The reset refuses while other database connections are open.

```bash
cd /srv/content-manager && docker compose stop app
```

Preview the proposed changes.

```bash
cd /srv/content-manager && docker compose run --rm migrate npx payload run scripts/reset-installation-id.ts
```

Then make the change and start the program again.

```bash
cd /srv/content-manager &&
  docker compose run --rm -e APPLY=1 migrate npx payload run scripts/reset-installation-id.ts &&
  docker compose up -d
```

If it says other connections are open, a nightly backup may be running: wait a few minutes and run
it again. Open Content Manager and follow [Set up a new school](#set-up-a-new-school) with the new
school's details. In **Manage → Installation status**, check the school code and the new ID.

## Enable browser updates

The shipped school image enables the update socket beside the backup socket. First start sets
`UPDATE_BROWSER_CONTROL=1` and makes the phone folder for container UID 1001. Keep the switch
at `0` on public installations. Only the existing administrator role can use it. The socket
starts the root worker for one fixed command at a time and allows status alongside it. There is
no update timer. ARES can place a signed offline update and both sidecars in
`/var/lib/lesson3-update/image/` before shipping the image.

### Rock test site

Run on the **Rock** as **david**, from the released test installation folder. These commands
need the release that includes browser updates and a working `update-signers`.

```bash
(
  set -euo pipefail
  read -r -p 'Rock test installation folder: ' rock_test_dir
  cd "$rock_test_dir"
  [[ -f .env && -s update-signers && -x scripts/school/install-services.sh ]]
  test -x scripts/school/update-job.sh
  sudo install -d -m 0755 /var/lib/lesson3-update/incoming
  sudo install -d -m 0700 -o 1001 -g 1001 /var/lib/lesson3-update/incoming/phone
  mkdir -p out/ops
  chmod 0755 out/ops
  sudo scripts/school/install-services.sh --rock-test --updates --start
  sed -i '/^UPDATE_BROWSER_CONTROL=/d; /^LESSON3_UPDATE_PHONE_DIR=/d' .env
  printf '\nUPDATE_BROWSER_CONTROL=1\nLESSON3_UPDATE_PHONE_DIR=/var/lib/lesson3-update/incoming/phone\n' >>.env
  docker compose up -d --no-deps --no-build --force-recreate app
)
```

`scripts/school/install-services.sh` writes the update services with the test folder filled in.
With `--rock-test`, the test folder can belong to your login. That login must already be in the
`docker` group. Only your login and root may change the program files and the folders above them.
If the script names a file or folder, fix its permissions as shown and run the block again.

Sign in as a Site administrator and open **Manage → Update Content Manager**. Check that it
shows the installed version. To disable the feature, set `UPDATE_BROWSER_CONTROL=0` in `.env`,
recreate the app and stop the socket after any job finishes.

The host keeps update records in `/var/lib/lesson3-update/browser/audit/`. They survive the
database going back. They contain the account, source, time, from/to versions and result.
Use `journalctl -u 'lesson3-update-jobs@*.service'` for errors. If a power cut interrupted an
update, use the original terminal command with the verified file held in
`/var/lib/lesson3-update/incoming/verified/` (USB, image or phone) or
`/var/lib/lesson3-update/browser/verified/` (internet). For an internet bundle, use
`update.sh --bundle`. Follow [Going back after an update](#going-back-after-an-update-848)
for the pending journal. Keep the verified files until the job finishes.

## Building offline updates

After the release images are published, CI builds the usual `lesson3-online-deploy.tar.gz`.
It reads the image pins from that bundle's Compose file and pulls each pin for Linux AMD64 and
Linux ARM64. For each processor type, it packages the unchanged deployment bundle with a
compressed `docker save` and a plain-text `MANIFEST`. CI checks that both saved Docker image
indexes match the release pins. The manifest records the version, platform, estimated disk space
for loading the images, file and index checksums, and the saved image IDs for the exact pins.
The draft release is published after the online bundle, both offline update files, and their three
checksums and three signatures have been attached (see "Signed updates" below).

The release builder uses `jq` and `zstd` to inspect the indexes and measure the unpacked image
layers. The updater checks free space on the installation disk and the disk used by the active
image store. On a server that starts containerd with custom storage settings, pass its actual
storage folder in `LESSON3_CONTAINERD_ROOT`.

School servers verify the manifest and both Docker indexes using their existing shell tools.
When Docker has lost a registry digest after loading an image, the updater checks the saved ID
and installs a local image name tied to that ID. Both classic and
containerd image IDs are recorded. The school boot check can verify that local name again. Update
progress and the previous deployment record are available in `out/ops/update/` on the host.

## Signed updates

Every release file a server can update from is signed by ARES: `lesson3-online-deploy.tar.gz` and
both offline update files each have a `.sig` beside them. A checksum only proves a file is not
damaged, because whoever makes a file can also make its checksum. A signature proves ARES made it.

**What the server trusts.** Each installation keeps `update-signers` in its folder (from
`deploy/online/update-signers`, OpenSSH allowed-signers format, principal `ares-lesson3`, namespace
`lesson3-update`). The installed updater checks an update's signature against that file with
`ssh-keygen -Y verify` before it unpacks anything or takes the backup. It never uses the
`update-signers` inside the update. The new release's copy replaces the installed one only after the
new version has started and answered.

**Key custody (owner).** The owner holds the one private signing key. It lives in two places only: the
owner's password manager, and the GitHub Actions secret `LESSON3_UPDATE_SIGNING_KEY`, which the release job
uses to sign. Nobody else keeps a copy, and it is never committed. Its public line is committed in
`deploy/online/update-signers`. The release job fails before publishing if the secret is missing,
or if a signature it makes does not verify against the `update-signers` that servers trust now:
the copy in the previous release tag (the release's own copy only for the first release that has
one). It also fails if the release's own `update-signers` holds no valid `ares-lesson3` key, because
servers trust that copy after the update. The job needs the full Git history for this, and it
checks the published file against the same key afterwards. A release never appears without its
signatures.

**What a refusal means.** "This update is damaged or not from ARES. Nothing was changed." means the
file, its `.sig`, or both were changed after ARES signed them, or the file was signed by a key this
server does not trust. The installation, its images and its backups are untouched. Download all the
files again from the release page. If the refusal repeats with fresh copies from GitHub, treat it
as a possible attack: do not override it, and check the release and the signing secret.

**Override (ARES staff only).** In a terminal, `ALLOW_UNSIGNED_UPDATE=1` skips the signature check
(checksums are still checked). The updater prints a warning and `status.json` records
`"signature":"override"`. If the last update succeeded and the new attempt stops at its first
checks, `status.json` keeps that success and adds `"unsignedOverride"` with the attempt's start
time. Use it only for a file you built or checked yourself. The browser update path must never set
it.

**Older installations.** A server installed before signed updates has no `update-signers`. It
updates on checksums once (DEPLOYMENT.md, "Older test servers without update-signers") and trusts
the shipped key from then on. `status.json` records `"signature":"no-trusted-key"` for that update.

**Rotating the key** (for example if the private key may have leaked). One release hands over to
the new key: it is signed by the current key and carries the new public line.

1. Make a new key on a trusted machine, as for the first one:
   `ssh-keygen -t ed25519 -N '' -C 'ARES Lesson3 updates' -f ~/lesson3-update-signing-new`
2. Replace the line in `deploy/online/update-signers` with the new public line, merge it, and
   release **with the current secret unchanged**. Servers accept that release because the current
   key signed it, and the release job checks it against the previous release's `update-signers`.
   After a server has taken it, the server trusts only the new key.
3. Straight after that release is published, replace the `LESSON3_UPDATE_SIGNING_KEY` secret with
   the new private key, save the new key in the password manager, and delete the old private key
   and both new key files from the machine. Every later release is signed by the new key.

A server that has not taken the handoff release still trusts only the old key, so it must take that
release before any later one. Its update to a later release is refused with "This update is damaged
or not from ARES": update it with the handoff release first, then the later one. If step 3 is
forgotten, the next release job fails before publishing, because the old key no longer matches. If
the old key leaked, do both steps quickly: until the handoff release reaches a server, that server
still accepts files signed by the old key.

## Going back after an update (#848)

DEPLOYMENT.md, "Going back to the previous version", describes the steps and files. In short:

- **The go-back copy** is `/var/lib/lesson3-update/go-back/lesson3-go-back-<key>-<UTC>.tar`
  (`database.dump` from `pg_dump -Fc`, plus `supporting-files.tar`), taken with the app stopped right
  after the pre-update backup. It is not encrypted and never leaves the server, so it is root's alone:
  the folder is `0700` and owned by root, the copy `0600`. Only an update run as root keeps one; one run
  as another login keeps none, says so, and a failed start then stops for ARES as before. `go-back.sh`
  needs root. `LESSON3_GO_BACK_DIR` moves the folder. `out/ops/update/previous.json`
  records it (`goBack`, and `goBackAt`, when the app stopped for it). Going back keeps it; the next
  update that succeeds deletes it and every older copy of the same installation, found in the folder
  and through the update records (`releases/*/go-back`), so a copy in a folder named before is retired
  too. `<key>` is the first 16 hex digits of the SHA-256 of the installation's real path, so
  installations sharing the folder never retire each other's copies.
- **The copy is checked before the update goes on (v1.37).** Docker can drop the last part of a container's
  output when the container stops, and still report success (seen with Docker 24.0.2 and 1.28 GB of
  attached files). So the container writes the file archive into the copy's folder itself, and the updater
  then compares the finished copy with the dump and with every file's name and size. If anything is
  missing, nothing is updated. `go-back.sh` refuses a copy that cannot be read to its end before it asks.
  ⚑ The updater already on a server makes the copy. So a server with v1.33 to v1.36 gets its first update
  with the technician's USB script (`scripts/school/tech-deploy-update.sh`, fifth version or later). That
  script checks the ARES signature and then runs the new release's own updater. The update page and
  `update.sh` on those servers can keep a copy that is cut short.
- **Room to go back.** Once the copy is written and before any migration, the updater checks the room
  the previous release's staged restore will need (its own rules): the whole copy, supporting files
  included, plus 128 MB in `TMPDIR` (else `/tmp`), and on the database volume the larger of the live
  database and 8 times the dump, plus 10 % and 256 MB, and on the volume of the attached files (where
  the restore unpacks them into a new folder) their size plus 64 MB. Places on one filesystem (the
  same device number, as `stat -c %d` shows on the host and in the containers) must hold their
  needs added up: the restore has all three at once. If any is short it removes the copy, starts
  the app again and stops unchanged. `go-back.sh` checks the same before it asks.
- **The backup login.** Run as root, the updater takes its encrypted pre-update backup as the owner of
  `out/ops` (`runuser -u <login>`, which sets that login's `HOME`), so the backup finds that login's
  rclone remote and writes files its browser jobs can use. A uid without a name stops the update
  before the backup. A copy taken before the first administrator holds no account; `--go-back`
  accepts that (a drill still requires one). Updating **from** a release before #848 makes
  no copy, and a failed start stops for ARES as before. The steps are in
  `scripts/lib/go-back-steps.sh`, because the #847 updater installs `scripts/` but no new top-level file.
- **First start without a port.** A new version starts from `.update-private-compose.yaml` (its
  Compose file without the app's `ports`). Before the app is stopped for the copy, `docker compose
  config --format json` of that file must show no `ports` and no `network_mode` for any service, however
  the release writes its YAML; otherwise the update is refused with nothing changed and is asked on `/login` from inside its container (`docker compose exec
  app node`, time-limited: the probe's time plus 2 seconds, so a stalled Compose CLI cannot hold the
  update). Only then is it given its port with its own Compose file (phase `publishing`). If that start
  fails and Docker never ran an app container with a published port (`docker compose ps -a -q app`,
  then `docker inspect`: a published port and a `StartedAt` other than `0001-01-01T00:00:00Z`; another
  program holding port 3001, say), nobody could reach it, so it goes back by itself. Once it ran with
  its port (phase `opening`; also when Docker cannot say) it is asked on `127.0.0.1:3001` again. A
  failure after `opening` stops with the new version kept and says to call ARES; the same command
  checks it again. It never goes back by itself then: work may be saved on it. The log printed after a
  failure is given 15 seconds.
- **An unfinished restore** (journal state other than `provisional`, `accepted`, `undone`) makes
  `update.sh` and `go-back.sh` refuse before they stop anything. `restore-db.sh --status` shows it.
- **The restore lock.** `update.sh` and `go-back.sh` take `out/ops/.restore.lock` (made for the owner
  of `out/ops`) before they read the restore journal and hold it until they exit, so a browser or
  terminal restore cannot start in between; one already running makes them refuse. The restore that
  goes back inherits it on descriptor 9 (`RESTORE_LOCK_INHERITED=1`; `restore-db.sh` checks that
  descriptor is the lock and holds it). Every other run that takes the lock is refused while
  `.go-back-pending` exists or `.update-pending` has a go-back copy and is not `opening` (or cannot be
  read): a power-cut update holds no lock, and its go-back would silently undo that restore.
- **Automatic go-back.** When the new version's first start fails, or its migration and first answer on
  `/login` together take more than five minutes (Compose is given up on after that, `timeout`),
  `update.sh` stops every service (so a migration still running cannot touch the database), puts back the previous deployment files (not `.env` or
  `update-signers`), brings up the previous `postgres` service alone, restores the copy with the
  **previous** release's `restore-db.sh --go-back`, starts the previous images and checks `/login`.
  The restore runs as root (only root can read the copy); the restore lock, journal, `restore.log`,
  `restore-retained/` and `restore-history/` are then given back to the owner of `out/ops` (the
  backup login on a school server), so browser backup jobs keep working; a run that carries on after a
  power cut gives them back too, also when the restore had already finished.
  Each step is a phase in `.update-pending/phase` (`going-back`, `restoring`, `restored`,
  `went-back`); the same command resumes from that state, without unpacking or space-checking the
  update file again (it must be the same file: method and verified checksum). The same holds for an
  update stopped at `copied`, `activating`, `publishing` or `opening` (the app is stopped then): it carries on from
  `.update-pending/bundle/` and `.update-pending/activation-compose.yaml` (the Compose file it
  activates, with the verified local image names of an offline file), and does not unpack, load,
  pull or space-check again. The restore that goes back bounds every step that waits on a container
  (migrating its staged copy, starting Gotenberg and the services, the checks: five minutes each,
  ten for the checks; each probe of the app 15 seconds), also on `--resume`; one that runs out of time
  fails and the updater says to call ARES. If the newer version changed how its database records its
  files folder (`supporting_files_storage`) so the previous release cannot read it, going back still
  goes on: that folder is recorded as unknown, so the newer database's files are kept, also by a later
  `--discard-previous`. If the previous version's check fails after the swap, the terminal and the
  backup status page say to call ARES (never to undo: `--undo` refuses a go-back). It ends with exit
  status 3, `status.json` result `went-back`, and the record moved to
  `releases/<old>-to-<new>.went-back-<UTC>/`, so the same update can be retried. Everything else the
  close does (removing the private Compose file and the top-level files the previous version did not
  have) happens before that move; the record's `phase` then becomes `closed`. A record still at
  `went-back` (a power cut right after the move) is closed by the next `update.sh` run, whatever file it
  was given, which exits 3 and does not try the new version again. The next run after that is a new
  attempt.
- **The restore's temporary folder.** `restore-db.sh` unpacks or decrypts into
  `$TMPDIR/lesson3-restore-<key>` (else `/tmp`; `<key>`: 16 hex digits of the SHA-256 of the
  installation's real path). It is never reused: every run that takes the restore lock first removes
  what an interrupted run left there (a symbolic link is removed, not followed), then makes it anew
  with `mkdir` (mode 0700). So a power cut while it unpacks a go-back copy leaves at most one copy of
  the dump, and the run that carries on has the room it was checked for.
- **Deliberate go-back.** `go-back.sh` (without `--confirm GO-BACK`, it only prints what would happen)
  refuses with nothing changed when there is no `previous.json`, the installed version is not the one
  that update installed, the copy is missing, the previous files are missing, or a previous image is
  no longer on the server. Its journal is `.go-back-pending/`, closed by one rename to
  `.go-back-finished.<id>` (removed at the next run). `status.json` records `"source":"go-back"`;
  running it without `--confirm` while one is unfinished leaves the recorded status as it is.
- **Reboots.** The school boot service (`scripts/school/first-start.sh`) refuses to start the app while
  `.update-pending` is past `backed-up` or `.go-back-pending` exists, until either reaches `went-back`.
  It holds the updaters' lock (`.update.lock`) from before that check until it has started the app, so
  an update resumed at the same time cannot take its copy in between; it waits for a running update
  or go-back, and those refuse to start while it holds the lock ("the server is still starting").
- **The newer database is kept.** Both paths use the A1 staged restore, which renames the replaced
  database to `lesson3_before_restore_<id>` and ends its journal `accepted` with `goBack: 1`
  (`--undo` is refused: going forward again means updating again; the backup status page says it
  cannot be undone). Drop it with
  `scripts/restore-db.sh --discard-previous` once nobody needs the work in it. Until then, a new
  live restore (terminal or browser) supersedes the journal and keeps it, with that database, in
  `out/ops/restore-retained/`. Nightly retention never drops a go-back's database.
- **One at a time.** `update.sh` and `go-back.sh` share a kernel lock (`flock` on `.update.lock`) and
  refuse to start while the other has an unfinished journal. Cut between the two renames of
  `scripts/`, they read their helpers from `.go-back-replaced/` and move nothing before the lock;
  only the go-back carrying on finishes the swap, and it keeps `.go-back-replaced/` until a complete
  `scripts/` is back, also when cut again while copying.
- **Tests.** `scripts/test-online-update.sh` and `scripts/test-offline-update.sh` cover each phase and
  a kill after each one with stubs. `scripts/test-update-go-back.sh` runs the real stack: a release
  whose migration changes the database and whose app fails `/login` while other pages answer goes
  back with the data unchanged (also after a cut inside the restore), never having had a published
  port; the restore files stay the backup account's; a go-back folder root does not own is refused;
  and a deliberate go-back after a good update, also cut after its restore finished.

## Preparing an ARES image

1. On the ARES image builder, use Ubuntu 24.04 or later and install Docker Engine with Docker Compose
   2.24 or newer, OpenSSL, curl and the OpenSSH client (`ssh-keygen`, which checks signed updates).
   Content Manager's installer, updater and go-back script refuse an older Docker Compose before
   they change anything.
   Use a Lesson3 release that includes school setup and the copied-server screen.
2. Verify the release bundle's checksum and unpack it into a new folder. We suggest
   `/srv/content-manager`; any safe folder works. The folder, the folders above it and the program's
   files must belong to root, because systemd runs its scripts as root. Unpacking as root does that:

   ```bash
   sudo install -d -m 0755 /srv/content-manager
   sudo tar --no-same-owner --no-same-permissions --strip-components=1 \
     -C /srv/content-manager -xzf lesson3-online-deploy.tar.gz
   ```

   The installer and the service script refuse an unsafe folder and say why. That is a web
   server's folder, where anyone could download `.env` and the installer files: anything in
   `/var/www`, `/srv/www`, `/srv/http`, `/usr/share/nginx` or `/usr/share/httpd`, or with a folder
   named `www`, `html`, `htdocs` or `public_html` in its path, also when reached through a shortcut.
   They also refuse folders the system empties or manages (such as `/tmp`, `/run`, `/media` or
   `/var/lib/docker`), the top of the disk and the top of a home folder.
   Set up the network so phones on the school network can reach `ares.local` on port 3001.
3. Load the exact images in the bundle on the image builder while it has internet access.
   The Docker image store in the finished disk image must keep the image digests.
   Run these commands in the installation folder.

   ```bash
   cd /srv/content-manager
   docker compose -f compose.yaml config --no-env-resolution --images > /tmp/lesson3-images
   while IFS= read -r image; do sudo docker pull "$image" || break; done < /tmp/lesson3-images
   sudo ./install.sh --check-images
   sudo ./install.sh --check-signing
   ```

   The first check exits successfully when every pin is available locally. The second proves that
   `ssh-keygen` can check a signed update; a school server needs it for every later update and
   may have no internet to install it then.
   If you transferred images with `docker save` and `docker load`, run the same check on the
   result. A local tag alone is insufficient when the transfer loses the digest.
4. Leave `.env` absent and leave Lesson3's containers and database volume uncreated.
   Install the school services. Leave out `--start` on the image builder, so they only start when
   a school server boots.

   ```bash
   cd /srv/content-manager
   sudo scripts/school/install-services.sh --school
   ```

   The script writes each service to `/etc/systemd/system` with this installation folder filled
   in, then enables it. It prints `services installed for` and the folder when it has finished.
   The browser sockets name user number 1001, the app container's user, and systemd must find a
   user with that number. A new server has none, so the script first makes a system user called
   `lesson3-app` with number 1001, with no home folder and no login shell, and says so in one line.
   If a user with number 1001 already exists under any name, the script makes nothing. If a user
   called `lesson3-app` exists with another number, the script stops before it writes any service,
   and says why. Rename or remove that user, then run the script again.
   The first service runs when `.env` is absent. The second checks existing installations on
   every boot, including starts interrupted after `.env` was saved. The backup socket lets the
   browser request a pre-change backup when a technician chooses **Start fresh**.

   For Mark's image, run the command in [Enable browser backups and the school
   timer](#enable-browser-backups-and-the-school-timer) instead. It also sets the backup login and
   adds browser backups, the backup timer and browser updates. Use the existing desktop login on
   the image.
5. Boot two disposable copies on separate machines or virtual machines with different hardware IDs.
   Keep both offline. On a phone on each server's local network, open
   `http://ares.local:3001/login` and look for **Set up this school**.
   Complete setup on each and check that **Manage → Installation status** shows different Installation IDs.
   Reboot one and check that its Installation ID and accounts are still there.
6. Test copies of both an unused and a set-up server on a different machine.
   The unused copy should open school setup with a fresh database.
   The previous database and file volumes and private settings are retained. Find the old volume name and
   `previous.env` in the private `.first-start-kept` folder. Keep them through school setup and
   avoid pruning unused Docker volumes while the old copy is needed.
   The set-up copy should show **This server was set up before** and keep the school's records.
   Sign in as the school's Site Administrator and choose **Keep everything** to test a move.
   On a separate disposable copy, configure backups and test **Start fresh**. The backup record
   should have a `premigrate-school-reset` label. The browser should open **Set up this school**.

The boot log is `out/ops/first-start.log`. The host's hardware ID is in `out/ops/hardware-id`.
The server retries recoverable start failures every 30 seconds, including after a power cut. If it
still does not start, check `journalctl -u lesson3-school-boot.service` or
`journalctl -u lesson3-first-start.service`, then read this boot log.
Lesson3 uses the system UUID or, if it cannot read a usable UUID, the address of the first wired
network adapter. If the boot log reports a missing image, load the pinned image and start
`lesson3-first-start.service` if `.env` is absent or `lesson3-school-boot.service` if it exists.

Automatic disk backups still need backup setup. The scheduler and encrypted backup need the ARES
recovery key and school backup settings. Follow [Set up backups](#set-up-backups) for those steps.

On an existing school server made from an ARES image, a technician can add the backup socket
after upgrading. On that server, run the following from the installation folder as the installation
operator with sudo access. `--start` starts the socket now.

```bash
sudo scripts/school/install-services.sh --school --start
```

The backup service must run as the host account that owns the backup records. The default is root.
For backups owned by another account, add `--backup-login` and that account's login to the command.
That account needs Docker access, its usual backup tools and write access to the
chosen backup folders and `out/ops/backup`. If **Start fresh** reports a backup failure, check
`journalctl -u 'lesson3-copied-school-backup@*.service'` on the host before retrying.
After starting fresh, set up backups for the new school using a new destination folder. Keep
the old folder and its recovery key with the old school's backups. Before running
`scripts/setup-school-backups.sh` for the new school, move the old setup checkpoints from
`out/ops/.school-backup-setup` to a private folder with the old school's records.

### Enable browser backups and the school timer

Use the existing desktop login that mounts the USB drive and owns the backups. It must be in
the `docker` group and able to write the backup folders. The browser sockets set
`SocketUser=1001`, the app container's user (the supplied images use 1001). The script makes
a user with that number when none exists, as described in
[Preparing an ARES image](#preparing-an-ares-image). The app's read-only mount needs to traverse
`out/ops`.

For Mark's image, set `BACKUP_LOGIN` below to the desktop login. Run it as the image technician
with sudo, from the installation folder, in place of the command in step 4 of
[Preparing an ARES image](#preparing-an-ares-image), and before first boot. The script adds the
login to the `docker` group. The browser jobs, timer backups and the **Start fresh** backup all run
as that login. First start gives the login ownership of the private `.env` and `out/ops`.
When Classroom Navigator is already installed, the script also adds the login to its `ares-backup` group,
so the backup can copy Navigator's files. If Navigator is installed later, follow
[Classroom Navigator's backups](#classroom-navigators-backups).

```bash
cd /srv/content-manager
BACKUP_LOGIN=replace-with-desktop-login
sudo scripts/school/install-services.sh --school --backups --backup-timer --updates --backup-login "$BACKUP_LOGIN"
```

The backup timer service starts only after setup has written `out/ops/backup-setup.json`. The
restore timer checks once a day and catches up at the next boot if the server was off. It removes
only expired copies kept by a browser restore or undo. On an existing school installation, run the
same command with `--start` added: it sets the backup login for all four services and starts the
sockets and timers. Before that, if `/etc/cron.d/lesson3-backups` already exists on a school server,
move it out of `/etc/cron.d`, so backups are not made twice.
Transfer ownership of `.env`, `out/ops` and the backup status files to that login if needed. Keep
`.env` mode 600 and `out/ops` mode 755. Set `BACKUP_BROWSER_CONTROL=1` in `.env` and recreate the app
so it reads the new value.
Each service starts only to do its work. The socket and timer wait in systemd between jobs.

The updater refreshes the services already installed by this script. It keeps the backup login
and which services are enabled. If you move the installation folder, wait for backup and restore
jobs to finish. Then run the same command with `--start` from the new folder.

The desktop login must be signed in so Ubuntu mounts the USB backup drive for it. Power-off
from a system service can require a Polkit rule even while the desktop is signed in. On Ubuntu,
if required, use `sudoedit /etc/polkit-1/rules.d/60-lesson3-backup-usb.rules` and fill in the
existing login and the approved USB drive's serial from `lsblk -d -o NAME,TRAN,SERIAL`.
For rotated drives, add each approved serial to the rule.

The second action, `power-off-drive-other-seat`, is needed when nobody is signed in at the server's
screen; the rule allows both actions, and only for that login and that drive.

```javascript
polkit.addRule(function (action, subject) {
  if (subject.user === 'replace-with-desktop-login' &&
      (action.id === 'org.freedesktop.udisks2.power-off-drive' ||
       action.id === 'org.freedesktop.udisks2.power-off-drive-other-seat') &&
      action.lookup('drive.serial') === 'replace-with-backup-usb-serial') {
    return polkit.Result.YES
  }
})
```

Try **Back up to USB** on the school network with the school's drive connected. If you do not see
the removal message, leave the drive connected and check
`journalctl -u 'lesson3-backup-jobs@*.service'`. Use a trusted school network for a check
that asks for the backup password. If power is lost during the check and the test database is
still present, inspect `lesson3_restore_check` before removing it. The browser refuses to
overwrite an existing database with that name.

#### Enable browser jobs on the Rock test site

On **Rock5b**, sign in as **david**. Run this after updating the test installation to a build
that includes the browser jobs. Wait for any backup or restore to finish first. Use the test
installation's own path and `.env`.

```bash
(
  set -euo pipefail
  read -r -p 'Rock test installation folder: ' rock_test_dir
  cd "$rock_test_dir"
  [[ -f .env && -x scripts/school/install-services.sh ]]
  mkdir -p out/ops
  chmod 0755 out/ops
  sudo scripts/school/install-services.sh --rock-test --backups --backup-login david --start
  sed -i '/^BACKUP_BROWSER_CONTROL=/d' .env
  printf '\nBACKUP_BROWSER_CONTROL=1\n' >>.env
  docker compose up -d --no-deps --no-build --force-recreate app
)
```

`--backups` adds the browser backup jobs and the daily restore clean-up, both as **david**. It
leaves out the hourly backup timer, because the Rock keeps its cron lines.

Keep the Rock's cron lines. If the test site uses USB, use the school's USB removal setup above.

Browser backup setup and **Backup time** on the Rock use **david**'s own crontab, the same lines as
step 5 of the manual setup below. **Backup time** replaces only the three `backup-db.sh` lines of
this installation: the daily line, the Sunday `--label weekly` line and the 1st-of-month
`--label monthly` line, each ending in `>> /srv/lesson3/out/backup.log 2>&1` with nothing after it.
Every other line stays, also one that runs `backup-db.sh` with another label (such as
`premigrate-…`), on other days, with more commands, or writing to another log or none. If `/etc/cron.d/lesson3-backups` exists on the
Rock, the time can only be changed there; to manage it from the browser instead, move those lines
into `crontab -e` once and run `sudo rm /etc/cron.d/lesson3-backups`. Setup on the Rock needs no
sudo when the disk backup folder already exists.

## Upload a whole grade in the browser

**Manage → Upload lesson plans, presentations and documents** takes one ZIP up to 4 GB that expands
to at most 8 GB. That is enough for a whole grade. The browser sends a ZIP over 64 MB in 8 MB parts.
An `aresUpload` background job then checks it and imports it one unit at a time. The administrator
can close the page and come back to the progress or the receipt. One upload job runs at a time. It
uses one of the job runner's slots (`JOBS_AUTORUN_LIMIT`, 2 by default). The other slot can already
prepare files, or make a download someone asked for, while the import goes on. A restart of the app
forgets uploads in progress and their temporary copies are swept. Upload the ZIP again after a
restart.

Before it accepts a ZIP, the app checks free space inside the app container. The container's
temporary folder (`/tmp`, on Docker's disk) needs room for the ZIP. The file volume needs room for
what it expands to, which the browser reads from the ZIP before sending it. Each disk keeps 5 GB
spare on top. If there is not enough, the upload is refused
with "The server doesn't have enough free space for this upload. It needs about N GB more." To see
the free space the app sees, run:

```bash
cd /srv/content-manager
docker compose exec -T app df -h /tmp /var/cache/lesson3
```

## Import ARES files from a server folder

Use the browser upload above where you can. Use `import-lessons.ts` as the fallback, for a folder of
lesson plans, presentations, teacher aids, pictures and supporting documents that the browser cannot
send. For example, use it for files brought to a school on a USB stick, or when the server is too
short of space to keep a temporary copy of the ZIP. Both imports check and import each unit with
the same code and give the same result.

1. Put the files in one folder. If you received a ZIP, unpack it first. Keep the folders inside it
   and keep `LESSONS.json` at the top if one was supplied. The import refuses symbolic links.
2. On the Rock, open the Lesson3 Compose folder and set `import_dir` to the folder you copied.
   This example uses a Grade 10 folder.

   ```bash
   cd /srv/lesson3
   import_dir=/srv/lesson3/out/ares-data/grade-10
   ```

   On a school server, open its Lesson3 Compose folder and use the mounted USB folder instead.
   Replace the login, stick name and folder with the ones on that machine.

   ```bash
   cd /srv/content-manager
   import_dir=/media/school/ARES-USB/grade-10
   ```

3. With Lesson3 running, run these lines. The importer uses the app's file volume and runs with
   the same user and group IDs as the app. This lets Lesson3 add, replace and remove files after
   the first import. The source folder is mounted read-only. If Lesson3's user cannot read the USB
   folder, copy it to a readable folder on the server and use that path.

   ```bash
   app_user=$(docker compose exec -T app sh -ec 'uid=$(id -u); gid=$(id -g); printf "%s:%s\n" "$uid" "$gid"') &&
   file_volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/cache/lesson3"}}{{.Name}}{{end}}{{end}}' "$(docker compose ps -q app)") &&
   test -d "$import_dir" && test -n "$app_user" && test -n "$file_volume" &&
   docker compose run --rm --user "$app_user" \
     -v "$import_dir:/import:ro" -v "$file_volume:/var/cache/lesson3" \
     migrate node node_modules/payload/bin.js run scripts/import-lessons.ts -- /import
   ```

4. Read the prompts before approving new subjects or grades and replacements. A presentation
   replacement can delete saved versions and drafts. Confirm each presentation that would delete
   someone's saved work. For a folder you have already reviewed, append `--yes` to approve other
   replacements and the creation of subjects and grades with no similar names. If a unit needs
   individual confirmation, the command skips that unit. Run it without `--yes` to review it.
5. Look for one result per unit. **Imported** means the unit was saved. **Unchanged** means there
   was nothing new to save. **Refused** gives the reason. Fix that unit and run the same command
   again. Other units can finish even when one is refused. Lesson3 prepares new Official files
   in the background.

The command returns 0 when it finishes successfully, 2 if a unit fails its checks or a
supporting document is left out because of its ARES ID, 3 if a release is refused, 4 if confirmation
is needed, declined or has gone stale, and 1 for an operational error.
Keep the source folder in place and unchanged until the command finishes.

## Temporary document storage

The generated-file cache defaults to 8 GB (8589934592 bytes). That keeps every prepared file for a
full grade, which needs about 6.5 GB: the PowerPoint and PDF for each Official presentation, plus
the lesson plans' Word (DOCX) and PDF files. A school with more grades should raise it.

Check **Temporary document storage** in **Manage → Installation status** to see how much space is in use
and whether background preparation has skipped files since the app started. To make more room,
set `ARTIFACT_CACHE_MAX_BYTES` in `.env` (the value is in bytes, for example `17179869184` for 16 GB)
and recreate the app container so it reads the new setting. A `.env` made before this default
changed still holds the old `ARTIFACT_CACHE_MAX_BYTES=536870912` (512 MB); change that line too.
Teachers can still request files when the cache is full. Their downloads can replace older
temporary copies.

Some updates change how documents are made. When the app starts after such an update, it empties the
prepared copies, because the old copies can no longer be used. It then prepares each Official lesson
plan's page, Word file and PDF and each Official presentation's PowerPoint and PDF again in the
background. Until the copies are ready, the first download takes a little longer. Uploaded
supporting files are kept.

The app records the current render versions in `render-versions.stamp` in `ARTIFACT_CACHE_DIR`.
It writes `deck-prewarm-queued.stamp` after it has queued all Official presentations. If the app
stops before that, it picks up the remaining queueing on the next start.
If emptying fails, the app still starts, logs
`Could not empty prepared documents from an older render`, and tries again at the next start.

## Publish teaching materials on Kenya Lessons

Run these steps on the Rock 5B as `david`. The public address for school setup is
<https://kenyalessons.org/teaching-materials/>. School servers use its `latest.json`. Phones can open
the same page to see the size before downloading.

The Rock also serves <https://kenyalessons.org/versions.json>, a file of a few hundred bytes with
the newest teaching-materials release (`materials`: id, date, size) and the newest app version
(`app`: version, date, size). On an Offline school, **Check for newer versions from this phone or computer**
reads it in the technician's browser over the device's own internet, from the setup page or Manage →
Update Content Manager. The browser fetches it from a page on `http://ares.local`, so it is served
with `Access-Control-Allow-Origin: *`. The browser sends no cookies and nothing about the school,
and the Rock sets none. The publisher below writes the `materials` part. The release step in
`docs/RELEASING.md` writes the `app` part.

### One-time setup on the Rock

Create the folder and set up a local web server for the releases. The new listener is on the Rock's
loopback address. Its public HTTPS connection comes through the existing Cloudflare Tunnel.

```bash
sudo apt-get update
sudo apt-get install -y jq zip unzip
if ! command -v nginx >/dev/null; then sudo apt-get install -y nginx-light; fi
# david writes both folders: versions.json lives in the parent, the ZIPs in teaching-materials.
sudo install -d -o david -g "$(id -gn david)" -m 0755 \
  /srv/lesson3/published /srv/lesson3/published/teaching-materials
sudo tee /etc/nginx/conf.d/lesson3-teaching-materials.conf >/dev/null <<'NGINX'
server {
    listen 127.0.0.1:3080;
    root /srv/lesson3/published;
    gzip off;

    location = /teaching-materials/ {
        add_header Cache-Control "no-store" always;
        try_files /teaching-materials/index.html =404;
    }
    location = /teaching-materials/latest.json {
        add_header Cache-Control "no-store" always;
        try_files $uri =404;
    }
    location = /versions.json {
        add_header Cache-Control "no-store" always;
        add_header Access-Control-Allow-Origin "*" always;
        try_files $uri =404;
    }
    location ~ "^/teaching-materials/ares-[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-f0-9]{64}\.zip$" {
        add_header Content-Disposition attachment;
        try_files $uri =404;
    }
    location / {
        return 404;
    }
}
NGINX
sudo nginx -t && sudo systemctl enable --now nginx && sudo systemctl reload nginx
```

In the Cloudflare Tunnel, put two rules for host `kenyalessons.org`, with paths
`^/teaching-materials/` and `^/versions\.json$`, ahead of its existing rule for the app. Point both
to `http://127.0.0.1:3080`. For a tunnel configured on the Rock, add this entry to its `ingress`
list, run `cloudflared tunnel ingress validate`, then run `sudo systemctl restart cloudflared`.
For a tunnel managed in the dashboard, add that host, path and service under Published application routes.
[Cloudflare Tunnel configuration](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/)

```yaml
- hostname: kenyalessons.org
  path: ^/teaching-materials/
  service: http://127.0.0.1:3080
- hostname: kenyalessons.org
  path: ^/versions\.json$
  service: http://127.0.0.1:3080
```

If the Rock was set up before `versions.json` existed, do two things once. Give `david` the parent
folder too, with `sudo chown david:"$(id -gn david)" /srv/lesson3/published`. Add the
`location = /versions.json` block above to `/etc/nginx/conf.d/lesson3-teaching-materials.conf`, then
run `sudo nginx -t && sudo systemctl reload nginx`.

### Publish a ZIP

Copy Mark's release ZIP onto the Rock. From `/srv/lesson3`, run the publisher. If the ZIP already
has a top-level `LESSONS.json`, give only the ZIP path. Otherwise give the release ID and the date
Mark supplied. The script labels a copy and prints the public ZIP link when it finishes.

```bash
cd /srv/lesson3
scripts/publish-teaching-materials.sh /path/to/marks-release.zip release-id YYYY-MM-DD
```

The file list in a publisher-added `LESSONS.json` records each file's SHA-256 and kind using the
standard release format. The app still checks the contents of each file before importing it.
A labelled ZIP is published byte for byte. The newest release uses
its own ZIP address, so a resumed download can keep reading the same file. Keep prior ZIPs available
while schools are downloading them.

Open the public page on a phone with mobile data. It should show the release date, size and download
link. Check that a request for one byte of the ZIP returns `206 Partial Content`.

```bash
latest=$(curl -fsS https://kenyalessons.org/teaching-materials/latest.json)
printf '%s\n' "$latest" | jq .
zip_url=$(jq -er .url <<<"$latest")
curl -fsS -D - -o /dev/null -H 'Range: bytes=0-0' "$zip_url"
```

The publisher also writes the `materials` part of `/srv/lesson3/published/versions.json` and keeps
its `app` part. Check that `versions.json` shows the new release and has the CORS header and no
`set-cookie`:

```bash
curl -fsS -D - https://kenyalessons.org/versions.json -H 'Origin: http://ares.local' |
  grep -iE '^(access-control-allow-origin|set-cookie):|"materials"'
```

At the school, sign in as a Site administrator and open **Set up this school → Teaching materials**.
Choose **Check online**. After you confirm the download, a verified ZIP appears with the other sources.
The school server keeps downloading if you close the page. To see progress when you return,
choose **Check online** and **Download and add as a source** again. If the download paused, this
also continues it. If this is the first check and the server is offline, the phone link shows
the current size on Kenya Lessons.

School setup checks ZIPs up to 4 GB compressed and 8 GB unpacked, with up to 512 MB of JSON per ZIP.
The school server keeps its most recent verified online ZIP in
`$ARTIFACT_CACHE_DIR/school-setup/incoming`. It removes the previous online ZIP after verifying
the new one. To keep older or additional ZIPs as sources, place them in `SCHOOL_INCOMING_DIR`.

## Benchmarks on the Rock

Run these from a separate checkout on the Rock. Both scripts build temporary Docker stacks and
remove their containers, images and storage on exit or Ctrl-C. They share Docker's build cache.

- `scripts/bench-rock.sh [path/to/plan.js|plan.json]` compares typing speed on `origin/main` and
  the current commit.
- `scripts/bench-full-grade.sh` measures the folder import, background preparation, storage and
  Manage for 26 synthetic units and 271 lessons. It uses the production Docker CPU and memory
  limits and the application's default cache ceiling. The report counts presentations skipped
  for cache space separately from failed jobs. With `--web-upload`, it zips the grade and imports
  it through the browser upload instead: it sends the ZIP in parts, then checks and imports it in
  the background. It reports the wall time of each stage and the app container's peak memory.

Check the plan first. `--lessons` is the total across all units. `--picture-mb` changes the target
size of the pictures for each lesson.

```bash
scripts/bench-full-grade.sh --dry-run
scripts/bench-full-grade.sh --units 2 --lessons 3 --picture-mb 0.5 --max-minutes 10
scripts/bench-full-grade.sh
scripts/bench-full-grade.sh --web-upload --units 67 --lessons 728 --max-minutes 10
```

Use Docker Compose with `config --no-env-resolution` and `jq` on the Rock. With `age`, `age-keygen`
and `rclone` available, the benchmark uses `scripts/backup-db.sh` to make one encrypted backup in its
temporary directory. If it cannot make that backup, the table gives the size of a tar of the
supporting files and names the fallback. The script uses a private network and publishes no host
ports. It uses temporary storage and creates no named volumes.

`--max-minutes` limits the preparation stage. The table shows any jobs left at the cutoff. Manage
loads three times after preparation, with the runner deferred for those reads if the time limit
was reached. The table shows successful PowerPoint and PDF phase times as median and 95th
percentile in seconds. Peak memory comes from each container's kernel counter since startup,
including file cache. Record the results in this section of OPS, not in the issue: copy the values
from the printed table into the matching rows below, with the date and the commit the run used.

With `--web-upload`, background preparation starts as soon as the import finishes, so the
preparation time in the table leaves out the first few seconds. The benchmark does not send the
expanded size the browser reads from the ZIP, so before the first part the server asks for room
for the most the ZIP could expand to: 8 GB plus the ZIP and the 5 GB margin. The app's 1,500 MB memory limit
includes Next.js and file cache, so the import itself should stay well below it.

Web upload of the 728-lesson grade (`--web-upload --units 67 --lessons 728`):

| Measure | Result on the Rock |
| --- | --- |
| Date and commit of the run | Not yet measured (#794) |
| ZIP size | Not yet measured (#794) |
| Web upload wall time (send, check, import) | Not yet measured (#794) |
| App peak memory, from start to receipt | Not yet measured (#794) |

## Optional PDF link library

Lesson prose can link to internet addresses and to PDFs in one flat directory on the Rock. This is a
read-only folder, not file management: Content Manager never writes, renames, replaces or deletes
the files. The Compose app receives only this mount:

```text
/srv/lesson3/out/resource-library  ->  /var/lib/lesson3-resources (read-only)
```

One-time setup after pulling the feature:

1. Set `PDF_LIBRARY_DIR=/var/lib/lesson3-resources` in the Rock's `.env` to enable authenticated
   PDF opening. Both templates leave the folder commented out. **Existing installations with this
   setting keep sign-in required after upgrade.** Leave it unset on ARES installations and paste
   ARES `/modules/` addresses instead. To deliberately publish the folder, separately set
   `PDF_LIBRARY_PUBLIC=1`; this makes eligible files available to anyone who can reach the site,
   independently of `PUBLIC_LIBRARY_ENABLED`. The default is `0`; an absent setting also stays
   authenticated. Do not set it to `1` until the operator has reviewed the folder for publication.
2. Copy a few PDFs into `/srv/lesson3/out/resource-library/` on the Rock. Use a flat directory,
   ordinary `.pdf` filenames, and files no larger than 25 MiB. Hidden files, subdirectories,
   symlinks, other extensions, and content without a PDF signature are not offered.
3. Run the normal `scripts/deploy.sh`; no database migration is involved. The app container must be
   recreated to receive the new read-only mount and environment value.
4. Sign in through the standard public HTTPS app address, open a lesson version for editing, and use
   *Insert link*. Selecting a PDF under *PDFs on the school server* inserts an absolute URL using that browser origin.

Opening a configured PDF requires an account unless `PDF_LIBRARY_PUBLIC=1`; listing filenames
always requires sign-in. Filename tokens are not secrets. Disabling Explore does not revoke an
explicitly published PDF folder. To require sign-in again, remove the publication opt-in or set it
to `0`, then recreate the app container; already downloaded copies cannot be recalled. Existing
public-exposure security configuration and the Going public checklist still apply on an internet
host. Do not rename or overwrite a linked PDF: the URL is stable only while the filename and bytes
stay stable.

⚠ The database backup does **not** include `out/resource-library`. Retain
the source PDFs elsewhere and be prepared to copy them back. A production resource library needs an
explicit backup/versioning policy before these files become records of value.

## Search engines

By default Content Manager asks search engines such as Google and Bing **not** to list the site.
Lesson plans already need sign-in, so without this the only pages a search engine could show are
the sign-in pages. Keep it this way unless the site goes public (the planned public library).

What the app does while the setting is off:

- every answer from the server carries the header `X-Robots-Tag: noindex, nofollow`;
- every page has a `<meta name="robots" content="noindex, nofollow">` tag;
- `/robots.txt` says `User-agent: *` and `Disallow: /`.

To allow search engines later:

1. Add `SEARCH_ENGINE_INDEXING=1` to the server's `.env`. Only the exact value `1` turns it on;
   `0`, `false`, empty or a missing line all keep search engines out.
2. Recreate the app so it reads the new value:
   `docker compose up -d --no-deps --force-recreate app`.
3. Check it worked: `curl -sI https://<site>/login | grep -i x-robots-tag` prints nothing, and
   `https://<site>/robots.txt` shows `Allow: /`.

To turn it off again, remove the line (or set it to `0`) and recreate the app the same way. This
stops search engines from adding pages, but it does **not** remove pages they listed while it was
on. The reason: `/robots.txt` now tells them not to visit the site, so they never fetch a page again
and never see its "do not list" signal. An address they already know can stay in search results for
a long time, often with no description. To remove such pages, ask each search engine directly:

- Google: in Google Search Console, verify the site, then use **Indexing → Removals → New request**.
- Bing: in Bing Webmaster Tools, use **Configuration → Block URLs**.

A Google removal lasts about six months. If a page shows up again after that, make the request again.

This setting is separate from `PUBLIC_LIBRARY_ENABLED`: switching on the public library does not
switch on search engines, and the other way round.

---

## Off-site backup store for Online schools

The Rock holds encrypted copies in a separate service at
`https://backups.kenyalessons.org`. The service has its own Docker project and data folder.
It does not use Content Manager's database or its sign-in. A school uses the login for its own
Installation ID. The store receives encrypted files and the small backup lists and checksums.
Keep the backup password and all recovery keys at their existing custody locations.

### Install on Rock5b as david

Run from the merged Lesson3 checkout at `/srv/lesson3`. Docker Compose and the existing
Cloudflare Tunnel are needed. The folder must be on the drive with the backup space.
Keep one store container for this folder. The store uses one process to coordinate writes and
quota checks.

```bash
cd /srv/lesson3/deploy/backup-store
sudo install -d -o david -g "$(id -gn david)" -m 0700 /srv/lesson3-backup-store
if [ ! -e .env ]; then
  (umask 077; cat > .env <<EOF
BACKUP_STORE_DIR=/srv/lesson3-backup-store
BACKUP_STORE_UID=$(id -u)
BACKUP_STORE_GID=$(id -g)
BACKUP_STORE_PORT=3081
BACKUP_STORE_QUOTA_BYTES=10000000000
BACKUP_STORE_MIN_FREE_BYTES=5000000000
EOF
  )
fi
docker compose up --build -d
curl -fsS --retry 15 --retry-connrefused --retry-delay 1 --max-time 5 \
  -o /dev/null http://127.0.0.1:3081/health
```

Add **backups.kenyalessons.org** to the Rock tunnel's Published application routes. Set the service
to `http://127.0.0.1:3081` and keep the public Host header. For a tunnel managed by a local file,
add this rule before its final catch-all. Route the DNS name to that tunnel, validate the rules
and restart cloudflared.

```yaml
- hostname: backups.kenyalessons.org
  service: http://127.0.0.1:3081
```

```bash
cloudflared tunnel ingress validate
sudo systemctl restart cloudflared
curl -fsS -o /dev/null https://backups.kenyalessons.org/health
```

Set Cloudflare to bypass caching and redirect HTTP to HTTPS for this hostname. Keep the port
behind the tunnel. The health check succeeds with an empty response. The school sends its one-time
code to `POST /enrol` over HTTPS. Issuing codes and running operator commands uses a private socket
inside the container. Keep request bodies and Authorization headers out of tunnel and proxy logs.

### Enrol a school

Ask the technician for the Installation ID shown in **Manage → Installation status**.
As **david** on the Rock, run the following with that ID:

```bash
cd /srv/lesson3/deploy/backup-store
docker compose exec -T store node admin.mjs issue-code INSTALLATION_ID
```

Send the code to the technician privately. It expires after 24 hours. Issuing a new code cancels
the previous one. The same Installation ID can register once. A second registration returns 409.

On the school server, finish **Set up backups** first. Keep the printed recovery sheet and a copy
of the locked school recovery key somewhere safe. Open **Manage → Backups**, choose
**Also back up to kenyalessons.org (off-site)**, enter the code and start the backup. The server
sends the Installation ID, school name and ARES school code. It saves the returned login in a
separate rclone config under `~/.config/rclone/lesson3-offsite/<installation-id>.conf`, owned by
the backup login. Its directory is mode 0700 and the file is mode 0600. Keep a private copy of that
config for a replacement server. It grants access to that school's encrypted copies. A replacement
also needs the school recovery key and its password, or assistance from ARES.

The first copy shows its total size and estimates the time once the upload rate is known. The
school's schedule checks off-site copies after disk and USB. When the connection drops, Backups
shows the last good copy and when the server could not connect. A school that switches to Offline
keeps its existing copies and login. Set the school to Online again to resume backups.

The school backup login uses `curl` and rclone with the chunker backend.

New off-site copies leave out Notes for later because the notes can contain learners' names.

#### Remove older off-site copies

Older off-site copies can contain Notes for later and learners' names. After updating the school
server, remove these copies even if the school has switched to Offline.

1. Confirm that the school has a disk or USB backup that restores correctly.
2. On a connected technician's computer, use the school's saved rclone config to list the backup
   archives in `kenya-lessons:`. Ask ARES for help if you cannot reach the store.
3. In that off-site store, delete each backup archive whose name does not end in
   `-without-notes.dump.age`, along with its matching `.files` and `.files.sha256` files. Use
   `rclone deletefile` through the chunker remote. Leave the shared `files/` folder in place.
4. List the off-site archives again and check that only copies ending in `-without-notes.dump.age`
   remain.

#### Restore a copy

For a browser restore on the Online school server, press **Choose a backup**, select a copy marked
**Kenya Lessons (off-site)** and follow the same password and date steps as for USB. The school
server reads its locked recovery key from the disk backup folder. From a terminal as the backup
login, `scripts/restore-db.sh --offsite --list` lists these copies. Use `--offsite --from` to read
one in a restore drill. For a replacement server with the school's original Installation ID and
saved rclone config, put the config in the backup login's config folder with the permissions above.
An ARES technician can also download the archive, lists and pool with the saved config and follow
the existing `--local-file` drill.

If the store registered a school but the connection dropped before the server saved the login,
ask ARES to check the store. For an empty school folder, remove the unused account and issue
a fresh code. Confirm that the folder has no backup files before doing this.

### Manual enrolment

For a manual transfer, as **david** on the Rock, replace the example values:

```bash
cd /srv/lesson3/deploy/backup-store
docker compose exec -T store node admin.mjs enrol <<'JSON'
{"installationId":"3fa85f64-5717-4562-b3fc-2c963f66afa6","schoolName":"Example School","schoolCode":"ARES-S0131"}
JSON
```

This sends `POST /enrol` over the private socket and prints the new login once. Send the username,
password and path securely to the school's technician. The store keeps one htpasswd hash per school.
A repeat for the same Installation ID returns HTTP 409. If the reply or login is lost, contact the
operator. Removal deletes that school's copies, so secure a complete copy before removing it to
enrol it again.

### Set up the school upload

Use these steps for manual transfers. Keep the school recovery key with the school and its disk
and USB copies. The store refuses files named like the school recovery key.

On the school server, use `rclone config` to make a WebDAV remote named `rockdav`. Set the vendor
to `rclone`. Set the URL to the hostname plus the path in the enrolment reply, including its final
slash. Enter the store username and password. Keep the rclone configuration readable by the
backup login alone.

Create a second remote named `rockbackup` with these settings:

```ini
[rockbackup]
type = chunker
remote = rockdav:
chunk_size = 90000000B
fail_hard = true
```

This keeps each upload request at or below 90 MB. Use one transfer at a time for a school.
Choose a new name for each stock rclone upload. After a failed write, rclone's WebDAV client
can send a delete for the destination name.
For example, `rclone copyto --transfers 1 ENCRYPTED_FILE rockbackup:daily/ENCRYPTED_FILE` writes
an encrypted file and `rclone ls rockbackup:daily` lists it. Normal rclone chunker can retry a failed
request while it is running. A fresh stock chunker command starts the interrupted file again.

For a resumable upload of a single encrypted file to a **new folder**, use the supplied upload
command on the source server. It needs local scratch space for one more copy of that file.

```bash
deploy/backup-store/upload.sh ENCRYPTED_FILE rockdav:verify-2026-12-15
rclone copyto rockbackup:verify-2026-12-15/ENCRYPTED_FILE ./verification.age
cmp ENCRYPTED_FILE ./verification.age
```

If it stops, run the same command with the same file and destination. Completed pieces in its
`.resume-…` folder are reused. The command reads back and checks every piece before it publishes the
chosen folder. If verification reports damaged or extra files, confirm that no transfer is using
that staging folder. Follow the cleanup steps below for that folder, then retry. Use `rockbackup`
when reading the published copy so rclone joins the pieces. For a full Content Manager restore, keep
the backup's lists, checksums and supporting-file pool in the layout described below. This store
does not change the school's backup schedule or configure that layout.

### List, remove and check space

From `/srv/lesson3` on the Rock, run:

```bash
scripts/backup-store-list.sh
df -h /srv/lesson3-backup-store
```

The list shows the Installation ID, school, code, last upload in UTC and bytes stored, including
completed upload pieces. You can list schools during backups. The byte totals are estimates while
schools are uploading or clearing old copies.

To delete a school's store and revoke its login, run
`scripts/backup-store-list.sh --remove INSTALLATION_ID` and type the school code when asked.
Confirm that the school has a usable copy elsewhere first. If a removal fails halfway, the list
shows **removal pending**. Repeat the same removal to finish it.

The default space limit is 10 GB per school. A refused request reports HTTP 507 and says whether
the school reached its limit or the drive is nearly full. The store keeps 5 GB free on the drive
by default. To change either number, edit `BACKUP_STORE_QUOTA_BYTES` or
`BACKUP_STORE_MIN_FREE_BYTES` in `deploy/backup-store/.env` and run `docker compose up -d` in that
folder. Changing a limit does not delete files.

When the drive is filling, use the list to find the largest stores. Ask the school technician to
confirm which copy they can restore. A technician can use `rclone deletefile` through the chunker
remote to remove an obsolete archive, its matching `.files` list and its `.files.sha256` checksum.
Keep the shared `files/` pool for the school's backup retention to check. If a resumable upload
has been abandoned, confirm that no transfer is using it, then purge only that specific
`.resume-…` folder through its WebDAV login. Rclone can also leave hidden temporary pieces if
power fails during a large upload. Check for those pieces if the store reaches quota after
interrupted uploads. Move the store to a larger drive if needed. Stop
the store before copying and copy the whole private folder, including `.state`. Point
`BACKUP_STORE_DIR` at the new copy, start the store and test a download before retiring the
old drive.

### Review checklist

- The enrolment request carries the school name, code and Installation ID. Its reply is a WebDAV
  login. Neither that form nor the upload instructions request a backup password or recovery key.
- The school encrypts the backup and each supporting file before upload. The store holds ciphertext
  and the lists and checksums used for retention and verification. No age key, passphrase or
  decryption command is configured in the container.
- The origin port binds to Rock loopback. The public route uses HTTPS with caching bypassed. The
  operator socket stays inside the container. The access log records accepted upload sizes and
  Installation IDs, with no credentials or file contents.
- Run `scripts/test-backup-store.sh` on a machine with Docker Compose. It uses a disposable folder
  and loopback port, with no Cloudflare or Content Manager dependency.

## Backups (encrypted, to server disk and USB or cloud)

Recently deleted keeps deletions for 30 days by default. Set `DELETED_ITEMS_RETENTION_DAYS` in the
server's `.env` to a positive number of days to change this period, then restart the app. The
nightly Payload job removes expired holds and their associated file bytes. Encrypted backups
include still-held records and files as of the backup. Their original deletion dates still apply
after a restore.


`scripts/backup-db.sh` takes one `pg_dump` through the Postgres container and encrypts it once with
`age`. It independently copies those encrypted bytes to `BACKUP_DISK_DIR` (default
`/var/lib/lesson3-backups`) and, when configured, `BACKUP_RCLONE_REMOTE` (USB or cloud).
An explicit empty destination disables it; at least one must be enabled. The **default** folder is
skipped with a note, not an error, until it exists and while no disk backup has ever succeeded there:
it needs root to create, and servers set up before disk copies have none (2026-10-27). Manage then
reports "Disk backup: None set up". A chosen folder, or a default one that has already held a backup,
must work. Existing cloud-only installs can also set `BACKUP_DISK_DIR=` to stop the note. Keep the disk folder outside
Docker volumes. It may be on the server's root device; a USB destination may not.
**The disk copy will not survive disk failure, theft, fire or a reinstall wipe.**

A real destination error makes the command exit nonzero **after trying both destinations**. An
unplugged USB drive is a neutral "not connected", so the disk backup can succeed while it is away.
Do not mistake this for an off-site copy: take the USB drive away when possible.

Each destination holds `daily/`, `weekly/`, `monthly/`, `premigrate/` and a shared `files/` folder.
The encrypted backup archive holds the database and a versioned list of supporting files. Each
supporting file is encrypted separately in `files/<sha256>.age`, where the SHA-256 is of its
original bytes. The archive and pool entries use the same recovery keys. Each backup place has its
own pool, so it can be restored independently. To change the keys, keep the old backup place and
use a fresh folder for each destination. This also applies when adding a school key to a place that
already has files encrypted only for ARES.

Change the retention defaults in `.env`.

| Copies | Server disk | USB or online |
| --- | --- | --- |
| Daily | 1 (`BACKUP_DISK_DAILY_KEEP`) | 7 (`BACKUP_DAILY_KEEP`) |
| Weekly | 1 (`BACKUP_DISK_WEEKLY_KEEP`) | 3 (`BACKUP_WEEKLY_KEEP`) |
| Monthly | 1 (`BACKUP_DISK_MONTHLY_KEEP`) | 3 (`BACKUP_MONTHLY_KEEP`) |
| One older monthly copy, up to 183 days old | `BACKUP_DISK_LONG_KEEP_DAYS` | `BACKUP_LONG_KEEP_DAYS` |
| Classroom Navigator's backups (never online) | 7 (`BACKUP_NAVIGATOR_KEEP`) | 7 on USB (the same setting) |
| Pre-update | Latest 1 (`BACKUP_DISK_PREMIGRATE_KEEP`) | 90 days (`BACKUP_PREMIGRATE_RETENTION_DAYS`) |

After keeping the newest monthly copies, the script keeps the oldest remaining copy within the
day limit. It reads the UTC date and time from the filename. Set the extra monthly copy's day
limit to 0 to turn it off. Each backup prunes its own stream after it succeeds.

Disk and USB check the space needed for the new archive, its lists and any missing or replacement
pool files. The disk reserves 5 GiB (5368709120 bytes, `BACKUP_DISK_MIN_FREE_BYTES`). USB
reserves 256 MiB (`BACKUP_USB_MIN_FREE_BYTES`). Temporary files used to prepare the backup
reserve 5 GiB by default. They use the disk copy's margin when both share a filesystem.
If a destination is nearly full, the backup records a space failure and tries the other destination.
Both copies need room for the shared temporary files.

The script checks the exact encrypted size of each pool file it needs. It copies missing files
and replaces files of the wrong size before it copies the archive, its plain-text `.files` list
of needed hashes and the `.files.sha256` checksum of that list. It records success last.
On disk and USB, it uses a temporary folder on the same drive. After an interrupted copy, run
the backup again. The next run discards the unfinished copies and fills in any missing files.
After retention, it removes pool files that none of the remaining backups needs, including
pre-update backups. If any remaining backup’s list is missing, unreadable or damaged, the script
keeps the entire pool and logs a warning. Older archives share the same naming scheme and have no
list, so the warning can continue until retention removes them.

When copying backups to another drive or storage account, copy the whole backup folder if you
can. Keep each archive in its stream folder, keep both list files beside it, and copy the shared
`files/` folder from that same place. The two list files are for cleanup. Restore reads the list
inside the encrypted archive. Use this version's restore script or a newer one for pooled backups.

The first run writes `.lesson3-installation` at each destination root using the database's installation
UUID. Old unmarked backups are adopted. A marker for another installation **refuses writes and
pruning**. Do not remove or replace a foreign marker to make the check pass: select that school's own
backup folder, or use **Move old backups aside** on Manage (`move_old` in
`backup-db.sh`), which moves the marker together with its backups. Invalid markers also refuse writes; a
failed database identity read permits no copies.

### Manual setup for existing online installations

1. **Binaries (no sudo — installed to `~/bin`):** `age`, `age-keygen`, `rclone` (arm64). See the install
   block at the bottom of this section if they are not already present (`command -v age rclone`).

2. **Encryption key — generate on your MAC, not the Rock** (so the private key never touches the box):
   ```bash
   age-keygen -o ~/lesson3-backup.key     # prints "Public key: age1..."
   ```
   - Store `~/lesson3-backup.key` (the PRIVATE identity) somewhere safe and durable — a password manager
     plus one more copy. **Backups encrypted only for this identity need it to recover.** Do NOT put this unlocked key on
     the Rock. When a separate school key is configured below, either matching key can open new backups.
   - Take the printed `age1...` PUBLIC key → it goes in the Rock's `.env` as `BACKUP_AGE_RECIPIENT`.

   ⚑ **SECOND RECIPIENT — do this for any installation that may be offline** (decided 2026-08-22,
   SPEC §11). Generate a second keypair that the SCHOOL keeps, and put its public key in the Rock's
   `.env` as `BACKUP_AGE_RECIPIENT_SCHOOL`. `backup-db.sh` then encrypts to both, and **either identity
   can decrypt independently** — no key is shared, and a school with no internet can restore without
   ARES. The school's private identity goes somewhere durable and off-box (a safe; not the server).
   ⚑ Forward-only: dumps written before you set it stay readable only by ARES. ⚑ The two keys must
   differ — the script refuses a duplicate, since it would grant no independent recovery.
   Manage → Backups' "School recovery key" statement reports which state an installation
   is in, and where `BACKUP_KEY_HELD_BY` says the private key is kept.

3. **Prepare the destinations.** Ensure the operator running cron can create/write the disk folder
   (for example, have an administrator create `/var/lib/lesson3-backups` owned by that operator with
   mode `0700`). Configure a USB or cloud destination as well when available.

   **Google Drive (headless OAuth):** on your **Mac** (has a browser):

   ```bash
   rclone authorize "drive"               # opens a browser; prints a token JSON blob
   ```

   On the **Rock**, `rclone config` → new remote named `drive`, type `drive`, and when asked
   "Use auto config?" answer **n**, then paste the token from the Mac. Make a base folder, e.g.
   `lesson3-backups`, in that Drive. The remote+path becomes
   `BACKUP_RCLONE_REMOTE=drive:lesson3-backups`.

   **Rotated USB drive (offline installation):** mount each drive at the same absolute path, create the
   backup directory on the mounted volume, and put the sentinel inside it once per drive:

   ```bash
   mkdir -p /media/lesson3-backup/lesson3-backups
   touch /media/lesson3-backup/lesson3-backups/.lesson3-backup-volume
   ```

   Then use `BACKUP_RCLONE_REMOTE=/media/lesson3-backup/lesson3-backups`. A plain local path must be
   absolute, resolve onto a mount backed by a different device from `/`, and contain that
   regular, non-symlink sentinel **before** `pg_dump`. An absent drive is recorded as not connected;
   an unsafe connected destination is refused while the disk destination is still attempted. It keeps the
   destination directory open and checks the mount identity around upload, so an absent or changed
   drive cannot silently redirect a dump onto the boot disk. (`findmnt`, supplied by `util-linux`, is
   required for local destinations.)
   Put the drive somewhere physically separate after the run and rotate it with another prepared drive.

4. **`.env` on the Rock** — add:

   ```dotenv
   BACKUP_AGE_RECIPIENT=age1xxxxxxxx...
   BACKUP_DISK_DIR=/var/lib/lesson3-backups
   BACKUP_USB_MAX_AGE=30d
   # Optional external destination; choose ONE:
   BACKUP_RCLONE_REMOTE=drive:lesson3-backups
   # BACKUP_RCLONE_REMOTE=/media/lesson3-backup/lesson3-backups
   # See the retention table above for optional overrides.
   # optional (monitoring): HEALTHCHECK_BACKUP_URL=https://hc-ping.com/<uuid>
   ```

   Retention and encryption are acted on by the scripts. The app reads destination, age and school
   recipient settings only to report their state. New school installations should use the setup
   command above rather than generating school keys or writing cron lines by hand.

5. **Cron — nightly + weekly + monthly** (`crontab -e`; the box is `America/Los_Angeles`, so these fire
   at 02:00 Pacific). Nightly → `daily/`, Sundays → `weekly/`, the 1st of the month → `monthly/`:
   ```
   # Disk keeps 1 daily / 1 weekly / 1 monthly. USB or online keeps 7 / 3 / 3.
   # Each can keep one extra monthly copy up to 183 days old.
   0  2 * * *  /srv/content-manager/scripts/backup-db.sh                 >> /srv/content-manager/out/backup.log 2>&1
   10 2 * * 0  /srv/content-manager/scripts/backup-db.sh --label weekly  >> /srv/content-manager/out/backup.log 2>&1
   20 2 1 * *  /srv/content-manager/scripts/backup-db.sh --label monthly >> /srv/content-manager/out/backup.log 2>&1
   ```
   Use the installation's own folder in place of `/srv/content-manager` (the Rock's is
   `/srv/lesson3`).

### Retention pruning (SPEC §11 retention policy)

`scripts/prune-db.sh` trims the two monotonically-growing bookkeeping tables (`payload_jobs`,
`rate_limit_counters`); it is idempotent, transactional, and a no-op once caught up. Windows are
env-overridable in `.env` (`PRUNE_EXPORT_JOB_DAYS` 14, `PRUNE_EMAIL_JOB_DAYS` 180,
`PRUNE_FAILED_JOB_DAYS` 90, `PRUNE_RATE_LIMIT_DAYS` 7). Runs nightly, after the backup so a
pre-prune snapshot always exists:

```cron
# Content Manager retention prune (completed export jobs 14d / email+ping jobs 180d / failed 90d / rate counters 7d)
30 3 * * *  /srv/content-manager/scripts/prune-db.sh >> /srv/content-manager/out/prune.log 2>&1
```

Use the installation's own folder in place of `/srv/content-manager` (the Rock's is `/srv/lesson3`).

Manual/dry check: run `scripts/prune-db.sh` once by hand and read `out/prune.log` (it prints the
windows it applied); counts before/after via
`docker compose exec postgres psql -U lesson3 -d lesson3 -c "SELECT count(*) FROM payload_jobs;"`.

### Run / verify

- Manual backup: `scripts/backup-db.sh` (writes to `daily/`).
- List external backups: `scripts/restore-db.sh --list` (or `--list daily` / `--list premigrate`).
  For disk-only recovery, use `BACKUP_RCLONE_REMOTE=/var/lib/lesson3-backups scripts/restore-db.sh --list`.
  Restore a disk file with `scripts/restore-db.sh --local-file /var/lib/lesson3-backups/daily/<file> --into lesson3_test`
  for a drill; the live replacement flags below are unchanged.
- **Records, one per destination and stream (Part 3a).** Every attempted destination writes
  `out/ops/backup/<disk|usb|remote>/<stream>.json` (`daily`, `weekly`, `monthly`, `premigrate`), replaced atomically:
  - **`lastSuccess`**, with `coversUntil` (the moment `pg_dump` began, so the newest work the backup is
    sure to hold), `completedAt`, file, size and destination;
  - **`seq`** on every attempt: one counter for all streams, advanced under the lock, so
    the page knows which attempt came last even when two share a second;
  - **`lastAttempt`**: time, sequence and `outcome` (`success`, `failure`, `notConnected`);
    failures include stage (`setup`, `destination`, `dump`, `encrypt`, `upload`, `record`, `space`)
    and one line of reason. Before writing backups, the script converts the separate old
    failure/not-connected fields into the newest attempt, preserving success and history. This includes
    records already in destination folders; the app reads only `lastAttempt`;
  - **`history`**: the last 31 `coversUntil` values, and `recordingSince`.

  A failed attempt keeps the stream's last success and history; a later success replaces the
  previous attempt. `backup-db.sh` holds an `flock` on `out/ops/backup/.lock` for the whole run;
  a second run waits (`BACKUP_LOCK_WAIT_SECONDS`, default 3600). A run that gives up waiting writes
  nothing. On the first new-script run, old `backup/<stream>.json` and version-1 `backup-status.json`
  are **moved** into the external destination's folder under that lock. Where a newer stream file
  already exists, the old duplicate is archived under `pre3a/`, never used to revive older success.
  The app reads only the destination folders, including relocated version-1 evidence; no directory
  inheritance remains. `out/ops`, not `out`, is mounted into the app read-only.
- **Manage → Backups** turns those records into separate statements, each up to date,
  attention or unknown. There is no overall "Protected":
  - **Backup up to date:** each destination's newest *routine* `coversUntil`; disk/cloud use
    `BACKUP_MAX_DATA_LOSS` (default `1w`), USB uses `BACKUP_USB_MAX_AGE` (default `30d`). Fresh disk
    never hides overdue USB. Malformed records never revive archived evidence;
  - **Routine backups:** how many of the last 7 days had one;
  - **Last attempt:** each destination’s newest success, failure or neutral not-connected event;
  - **Agreed recovery time:** `RECOVERY_TARGET_TIME`;
  - **Full recovery:** "Not yet tested" until Phase B;
  - **Who recovers:** `BACKUP_RECOVERY_CONTACT`;
  - **School recovery key:** "Password-locked (set up …)" from the matching setup receipt, or the
    earlier manual-key status with `BACKUP_KEY_HELD_BY`;
  - **Restore:** while a restore journal is open.

  Dates and times are shown in Kenya time. The destination, every stream's last success and
  attempt, and the school key's short fingerprint are under *Technical details*.
- **The first two hours after boot:** the age warning and the warning for a week with no routine
  backups wait for two hours of host uptime. If uptime is unavailable, warnings appear straight
  away. A failed attempt is shown straight away in either case. The Linux app container shares the
  server's boot clock, so restarting Content Manager does not restart the wait.
- **Backup and recovery settings.** `BACKUP_MAX_DATA_LOSS` and `RECOVERY_TARGET_TIME` take `12h`,
  `1d` or `1w`. `RECOVERY_TARGET_TIME` says "Not agreed" until set. `BACKUP_RECOVERY_CONTACT` (who, and how to
  reach them) and `BACKUP_KEY_HELD_BY` (where the private key is kept) are shown as "Recorded as …",
  unverified. For online installs the Site Administrator holds the read-only backup-storage
  credential (operator decision 2026-10-21). The app reads these at start, like every System setting. After changing them in a bundle
  installation, run `docker compose up -d --no-deps --no-build --pull never --wait app` to recreate
  the app with the new values; a plain restart keeps its old environment.
- ⚑ **A pre-update snapshot is not a schedule.** `deploy.sh` and `update.sh` take a `premigrate` backup
  on every deploy, so a box with no cron at all still has recent successes — which is why "Backup up to
  date" and "Routine backups" count only `daily`, `weekly` and `monthly`.
- ⚑ **And no statement proves a backup is RESTORABLE.** A record says an upload succeeded, not that the
  ciphertext decrypts or that `pg_restore` accepts it. Only the drill below establishes that for one
  backup, and only Phase B's acceptance test can change "Full recovery: Not yet tested".

### Isolated HTTP/browser test stacks

`npm run test:http` and the legacy-named `npm run test:rock` write and delete test records. They
require an isolated app/database and must never target the live Rock or another live deployment.
A folder from a normal installation is not a substitute for the mandatory committed PDF fixture.

Load `docker-compose.yml` plus `docker-compose.test.yml` under a disposable project name (AGENTS.md
has the isolation rules). The override starts the ordinary app with `PDF_LIBRARY_PUBLIC=1`, and
an internal-only `pdf-private` service running the same production build with the publication flag
unset. Both mount `public-wire.pdf` read-only; neither mode's authorisation test skips. The private
service publishes no host port and shares only the disposable test database/cache. The existing CI
Stack up command already loads this override; no workflow edit is needed for these two modes.

### CI and local test rate-limit state

A failure in `tests/int/authRateLimit.int.spec.ts` or "Sign-ups are temporarily paused" can be
caused by test-environment limits, but a successful retry alone does not establish the cause.
Current CI uses an isolated database per job; it does not preserve database counters across runs.

Check the failing bucket, fixture configuration and counter state. A long-lived local test database
can accumulate counters across suites; recreate only the disposable test database or use the
scoped local reset documented in AGENTS.md. `app/test.env` deliberately carries **no** signup-budget
override: trusted Local-API fixture creates are classified by `overrideAccess` and do not spend the
budget. Never add headroom to a runner that can reach a shared database, and never clear production
counters merely to make a test pass. The 2026-08-27 same-commit retry incident remains history, not
proof of persistence.

### Restore drill (do this periodically — an untested backup is not a backup)

For the school's **password-locked** `school-recovery-key.age`, use the drill command in
[Check a backup](#check-a-backup) in Part 1 and type the recovery-sheet password when
asked. That locked file can stay beside the backups. The workstation procedure below is for an
**unlocked private identity** kept off the server. Neither drill replaces the live school database.

Keep the unlocked `age` identity off the server. Copy the encrypted backup file and the `files/`
folder from the same backup place to the machine that holds the identity. Keep the stream folder so
restore can find the files next to it.

```bash
# 1. Set the backup's actual file name and copy it with its pool.
BACKUP_FILE=lesson3-YYYYMMDDTHHMMSSZ.dump.age
DRILL_DIR="$(mktemp -d)"
rclone copy drive:lesson3-backups/daily "$DRILL_DIR/daily" \
  --include "/$BACKUP_FILE" --include "/$BACKUP_FILE.files" --include "/$BACKUP_FILE.files.sha256"
rclone copy drive:lesson3-backups/files "$DRILL_DIR/files"

# 2. Run the drill against a local Compose stack with postgres up.
AGE_IDENTITY=~/lesson3-backup.key \
  scripts/restore-db.sh --local-file "$DRILL_DIR/daily/$BACKUP_FILE" --into lesson3_restore_check

# 3. Drop the disposable database and remove the temporary backup folder.
docker compose exec -T postgres psql -U lesson3 -d postgres -c 'DROP DATABASE lesson3_restore_check;'
rm -r -- "$DRILL_DIR"
```

For an older backup with no `files/` folder, copy the archive in step 1 and continue with the
drill. If the copied pool is somewhere else, add `--pool-dir /path/to/files` to the restore command.

`--local-file` skips `rclone` and `BACKUP_RCLONE_REMOTE` entirely; `restore-db.sh` reaches Postgres via
`docker compose exec`, so it restores into whatever stack you run it from — on a workstation that is the
dev stack, which is already the disposable target a drill wants. The decrypted dump and pooled
files are staged in a private `mktemp -d` directory. The script removes it on exit.

⚑ **The script prints `RESTORE DRILL PASSED` only if verification succeeded**, and exits non-zero
otherwise. It counts **every table in the restored database** — 29 of them at the time of writing — and
gates on two things: a short hand-picked list must be **present** (`lesson_plans`,
`lesson_bundle_versions`, `users`, `subjects`, `subject_grades`), and `users` must have rows, because
every installation has at least one administrator account. Zero rows elsewhere is reported, not failed.
⚑ **An empty curriculum or lesson-plan table is a NOTE, not a failure** (corrected 2026-10-17): a backup
of a new installation taken before any curriculum was added is a real, recoverable backup, and the old
rule called it unrecoverable. The note says what it means: if the installation *had* lesson plans when
the backup was taken, this backup does not contain them. Branch cover: `scripts/test-restore-db.sh`.

⚑ **The list is derived from the database, not maintained by hand, and the hand-maintained version was
already wrong.** It named twelve tables and silently skipped `favorites`, `messages` and `edit_recovery`
— registered collections with real rows — so the drill printed PASSED without ever looking at them. A
list that has to be edited in lockstep with `payload.config.ts` rots towards under-verification, which is
the failure that looks like success. It also used to print two counts followed by `|| true`, so a failed
verification still exited 0.

⚑ **Do NOT copy an unlocked private identity onto the server for a drill.** It is unnecessary now that `--local-file`
exists, it puts an unlocked secret on the box custody is designed to keep it off, and `shred`
cannot reliably promise erasure on the SSD it would land on.

### Restore into the live database (staged; design A1, 2026-10-21)

A genuine restore, not a rehearsal, is the only situation where bringing the identity to the server is
justified. Run it on the server, from the installation directory, with the app **left running** — the
script stops it at the right moment:

```bash
AGE_IDENTITY=/path/to/lesson3-backup.key \
  scripts/restore-db.sh --from daily/lesson3-<TS>.dump.age --into lesson3 --force-prod
# For a local copy, use --local-file /path/to/daily/lesson3-<TS>.dump.age and keep its files/ folder
# next to daily/. Keep the archive's original name. Its date is what you type to confirm.
# Optional: --pool-dir /path/to/files sets a different local pool location.
# Optional: --check-plan <lesson plan id> picks the plan it renders.
```

⚑ **The live database is never dropped by a restore.** Until 2026-10-21 `--force-prod` ran
`DROP DATABASE lesson3` before `pg_restore` and checked only afterwards, so a truncated or incompatible
backup destroyed the live data before anything had looked at it. Now:

1. **Preflight, touching nothing:** the backup is named and carries its date; there is room in the
   temporary directory for the decrypted dump; the key decrypts it (authenticated, so a truncated file
   fails here); `pg_restore` accepts it; each pooled file decrypts and matches its size and SHA-256;
   the database volume has room for a second copy (the larger of
   the live database and 8 × the dump, plus 10 % and 256 MB — an estimate, not a measurement on a large
   corpus; `RESTORE_DUMP_EXPANSION` changes the multiple); the installed version and its
   migration list are known.
2. **Stage** into `lesson3_incoming_<UTC>`: the drill's all-table count check; then the schema check —
   the backup's `payload_migrations` must be the installed software's first N migrations. A backup from
   **newer** software is refused. Then the installed `migrate` image runs against the **incoming**
   database only.
3. **In-server check** on the incoming database: `app/scripts/restore-check.ts`, run in the `migrate`
   image, reads a lesson plan through Payload's Local API and renders its DOCX and PDF (through
   Gotenberg). No password; nothing is written. A backup with no lesson plans says rendering was not
   exercised.
4. **Typed confirmation** — the backup's date. The script prints exactly what it will do first.
5. **Stop writers:** stops every running service except `postgres` and `gotenberg` (the app, and with it
   the job queue), sets `ALLOW_CONNECTIONS false` on `lesson3`, ends remaining connections, and checks
   none remain.
6. **Swap in one transaction:** `lesson3` → `lesson3_before_restore_<UTC>`, the incoming copy → `lesson3`.
   Both renames commit together or neither does. The old database keeps refusing connections.
7. **Empty the export cache** (it is keyed by version id, and the restored database will reuse ids whose
   cached files came from the old one), **start the app**, and repeat the check against the live system.
   If cache deletion fails, the app stays stopped and the journal remains `swapped`. Fix the cache's
   permissions or filesystem fault, then run `scripts/restore-db.sh --resume`; it retries invalidation
   before startup. Undo uses the same gate and remains `undo-swapped` until invalidation succeeds.

Any refusal or failure in steps 1–4 leaves the live database exactly as it was and drops the incoming copy.

**The result is provisional.** Sign in, open a known lesson, export it as DOCX and PDF, then:

```bash
scripts/restore-db.sh --confirm            # records that a person checked it
scripts/restore-db.sh --discard-previous   # later: drops lesson3_before_restore_<UTC> (type its name)
```

**Undo** — until `--discard-previous`, `scripts/restore-db.sh --undo` puts the previous database back.
⚑ **Work saved after the restored database went live is lost by undoing.** So the undo stops the app,
then takes a backup of the current database with `backup-db.sh --label premigrate-prerestore-undo-<UTC>`
(stopping first, so the backup holds every write), and only then swaps back in one transaction and
restarts. The restored database is kept as `lesson3_undone_<UTC>` until `--discard-previous`. If that
backup fails, nothing is undone and the app is started again.
Before a school recovery key is set up, browser undo saves this copy in
`before-setup/undo-<UTC>` inside the server's disk backup folder. If that folder cannot be used,
undo uses the configured USB or online place. This copy opens with ARES's key.
If backups are set up and a backup place belongs to a different installation than the restored
data, browser undo saves the safety copy in `restore-undo/<UTC>` inside the server's disk backup
folder. It keeps the locked school key beside the copy when the key is available.

**If the automatic check after the swap fails**, the script says so, offers `--undo` (or `--resume` to
repeat the start and check), and does nothing else on its own.

**Interrupted?** Every step is recorded in `out/ops/restore-journal.json` before the next begins, with a
timeline in `out/ops/restore.log`. Run `scripts/restore-db.sh --status` to see it and
`scripts/restore-db.sh --resume` to finish. Before the typed confirmation, resume **reverses** (drops the
incoming copy; nothing live had changed). After it, resume **completes** what was confirmed — whether
the swap committed is read from Postgres's catalog, not inferred. An undo resumes the same way. One
run at a time holds a kernel `flock` on `out/ops/.restore.lock`; the kernel releases it however the
run ends, so a killed run leaves nothing to clear. A closed journal is kept under
`out/ops/restore-history/`. Only one restore can run at a time. If another browser restore starts,
the earlier completed journal waits in `out/ops/restore-retained/` until its original deadline.

Branch cover: `scripts/test-restore-db.sh` (stubbed, CI). The real thing, against an isolated stack
laid out like a release-bundle installation — swap, terminated and refused connections, migrate on the
incoming copy only, every interruption point, startup failure, undo with post-swap work in the undo
backup, `--discard-previous`: `scripts/test-restore-db-stack.sh`.

### Move a database without restore-db.sh (second site, Postgres major upgrade)

Supporting files and deck pictures are not in the database dump. They live in
`supporting-files/<storage key>` on the app's file volume, and the key is stored in the database itself
(table `supporting_files_storage`), so it moves with the data. Background:
`app/src/lib/supportingFileStorage.ts`.

- **Postgres major upgrade by dump and restore, same server:** nothing extra. The dump brings the key and
  the file volume is unchanged, so the files are found. (If the app had not started since the update that
  added keys, the database also records the old folder its files are in, and the app moves that folder at
  its next start.)
- **A new server from a backup.** First decide which case this is:
  - **the same school's replacement server** (its own backup): it keeps the school's installation ID.
    Restore as below, then start it.
  - **a different school** seeded from a prepared database: restore as below, then, before anyone uses
    it, follow [Prepare a machine for another school](#preparing-a-machine-for-another-school--give-it-its-own-installation-id)
    if the copied-server screen opens. Otherwise follow [Reset the installation ID from the terminal](#reset-the-installation-id-from-the-terminal)
    to choose the right route for the copy.

  For a backup with a shared file pool, bring the backup file and its `files/` folder. Run the
  [staged live restore](#restore-into-the-live-database-staged-design-a1-2026-10-21). It checks every
  file before preparing the new database.

  The hand restore below is for older backups with the supporting files inside the archive or no
  supporting files. Use it on an empty new installation. Run it from the installation directory with
  your two paths filled in. It is one script on
  purpose: the decrypted backup goes only into a private temporary folder (`umask 077`, `mktemp -d`),
  which is removed however the script ends, as `restore-db.sh` does. It leaves the app stopped. ⚑ Every
  `docker compose` line reads its input from `/dev/null` or a file: the script itself arrives on standard
  input, and `docker compose exec` and `run` pass standard input on by default, so without that the first
  of them would swallow the rest of the script and it would stop there without an error.

  ```bash
  AGE_KEY=/path/to/lesson3-backup.key BACKUP=/path/to/lesson3-<TS>.dump.age bash -euo pipefail <<'STEPS'
  umask 077
  WORK="$(mktemp -d)"
  trap 'rm -rf "$WORK"' EXIT
  age -d -i "$AGE_KEY" -o "$WORK/backup" "$BACKUP"
  if head -c 13 "$WORK/backup" | grep -q '^database.dump'; then
    MEMBERS="$(tar -tf "$WORK/backup")"
    if [ "$MEMBERS" != "$(printf 'database.dump\nsupporting-files.tar')" ]; then
      echo 'Use restore-db.sh and bring the files/ folder from the backup place.' >&2
      exit 1
    fi
    tar -xf "$WORK/backup" -C "$WORK"
  else
    mv "$WORK/backup" "$WORK/database.dump"
  fi
  docker compose exec -T postgres pg_restore -l <"$WORK/database.dump" >/dev/null
  docker compose stop app </dev/null
  docker compose exec -T postgres dropdb -U lesson3 --if-exists lesson3 </dev/null
  docker compose exec -T postgres createdb -U lesson3 lesson3 </dev/null
  docker compose exec -T postgres pg_restore -U lesson3 -d lesson3 --no-owner <"$WORK/database.dump"
  docker compose run --rm -T migrate </dev/null   # a backup from before storage keys gets its key here
  KEY="$(docker compose exec -T postgres psql -U lesson3 -d lesson3 -tAc \
    'SELECT storage_key FROM supporting_files_storage;' </dev/null)"
  if [ -f "$WORK/supporting-files.tar" ]; then
    docker compose run --rm --no-deps -T --entrypoint sh app -ec \
      'dir="${ARTIFACT_CACHE_DIR:-/var/cache/lesson3}/supporting-files/$1"; mkdir -p "$dir"; tar -xf - -C "$dir"' \
      sh "$KEY" <"$WORK/supporting-files.tar"
  fi
  STEPS
  ```

  If it stops part-way, the temporary folder is still removed; fix the cause and run it again. When it
  has finished: for the same school, start it with `docker compose up -d`; for a different school, run
  the installation ID reset first (the link above; the app is already stopped), then start it.
- **Files missing after a move made with older software** (before 2026-11-29 folders were named by the
  database's OID, a number, which such a move changes): the files are still on the volume in
  `supporting-files/<old number>`. Stop the app, rename that folder to `supporting-files/<KEY>` (the
  query above), and start the app.

⚑ **Never put a hand-made copy beside its original on the same server** (`pg_restore` into a second
database, `CREATE DATABASE … TEMPLATE lesson3`). It keeps the original's key, so both databases use one
folder, and deleting a file in either removes it from both. For a copy on the same server use
`scripts/restore-db.sh --local-file <backup> --into <name>`, which gives the copy its own key and its own
files. If such a copy already exists, `restore-db.sh` will not delete the shared folder when it drops it.

⚑ **What this does not establish.** A passing restore shows that this backup, on this server, came
back and rendered one lesson. It is not evidence that the installation could be rebuilt on another
machine — that is Phase B's acceptance test (`docs/archive/DESIGN-backup-recovery-2026-10-21.md`), and until it
has passed nothing may describe an installation as recoverable.

### ⚑ Last drill: 2026-08-22 — PASSED, and what that does and does not establish

| Established | How |
|---|---|
| The held identity matches the backups | `age-keygen -y` on the identity equals the Rock's `BACKUP_AGE_RECIPIENT`. ⚑ The single check most worth repeating: a mismatched key makes every backup permanently unreadable and looks fine until the day it matters |
| The ciphertext is intact and authentic | `age` decryption **succeeded**. This is authenticated encryption, so it is far stronger evidence than comparing a downloaded file's length against `rclone lsl` — equal length proves only equal length |
| `pg_restore` accepts the dump | restored into a disposable database with no errors |
| The corpus comes back | every table in the restored database was counted — 29 tables, 25 of them non-empty — and the headline figures matched live: 85 lesson plans, 85 versions, 7 users, 7 subjects, 7 subject-grades, 4 editing-access grants, 728 lessons, 3,640 framework rows, 3,640 resource links, 30 messages, 5 edit-recovery rows |
| Nightly backups are being produced | seven consecutive `daily/` files, 2026-08-16 → 08-22, at 02:00 local |

**What it does not establish, stated so nobody rounds it up:**

- **Not a row-by-row comparison.** Matching counts across twelve tables is a strong representative check,
  not proof that every field of every record survived. Broader corpus comparison is future work.
- **Not proof that `cron` produced those files.** Seven files at 02:00 is evidence consistent with the
  nightly schedule; it does not exclude another scheduler or manual runs.
- **Nothing about USB destinations.** This drill used a Drive backup. A rotated-USB installation should
  run its own drill from the drive.
- **Nothing about the offline-recovery gap** — see SPEC §11: a school with no internet cannot decrypt its
  own backups, because the identity is not theirs to hold.

### Installing age + rclone to ~/bin (arm64, no sudo)

```bash
mkdir -p ~/bin
# age + age-keygen
curl -fsSL https://github.com/FiloSottile/age/releases/latest/download/age-$(curl -fsSL \
  https://api.github.com/repos/FiloSottile/age/releases/latest | grep -oP '"tag_name":\s*"\K[^"]+')-linux-arm64.tar.gz \
  | tar -xz -C /tmp && mv /tmp/age/age /tmp/age/age-keygen ~/bin/
# rclone
curl -fsSL https://downloads.rclone.org/rclone-current-linux-arm64.zip -o /tmp/rclone.zip \
  && cd /tmp && unzip -oq rclone.zip && mv rclone-*-linux-arm64/rclone ~/bin/ && cd -
# Ensure ~/bin is on PATH for interactive shells (the scripts add it themselves for cron):
grep -q 'HOME/bin' ~/.profile || echo 'export PATH="$HOME/bin:$PATH"' >> ~/.profile
```

---

## Deploy (with pre-migration snapshot)

**Developer-managed Rock source checkout only.** For a school installed from a release bundle, use
its `update.sh` and **Update to a later release** in `DEPLOYMENT.md`; do not use this procedure.

Use `scripts/deploy.sh` instead of a bare `docker compose up`: it pulls, takes a `premigrate-<sha>`
snapshot, builds, then `docker compose up -d --no-build` (the one-shot `migrate` runs first), and waits
up to five minutes for `http://127.0.0.1:${LESSON3_HTTP_PORT:-3001}/login`. Set optional
`LESSON3_HTTP_PORT` in `.env` to change the host port; the readiness check uses the same setting. It
prints `deploy: OK` only after that probe succeeds. **No snapshot, no
migrate:** if backups aren't configured yet it REFUSES (so a destructive migration can't run with no
restore point). To deploy before backups are wired, run `ALLOW_UNBACKED_DEPLOY=1 scripts/deploy.sh`
explicitly.

If the pre-update snapshot fails, the deploy stops before it builds or migrates anything, and prints
`deploy: stopped before building or migrating: the pre-update backup failed (see the message above). The
site is still running the previous version.` Read the backup message above it (for a folder that belongs to
another installation, see [a reused backup folder](#backup-folder-another-installation)), fix it, then run
`scripts/deploy.sh` again.

### Running a second instance on the same host

Give the second instance its own directory and `.env`. Set a unique `COMPOSE_PROJECT_NAME`, a different
`LESSON3_HTTP_PORT` (for example `3002`), its own `BACKUP_DISK_DIR` and `BACKUP_RCLONE_REMOTE`, and
`AUTH_TRUSTED_PROXY_CIDRS` to that project's network gateway CIDR. This keeps its containers, backups,
published port and trusted proxy separate from the first instance. Each instance also publishes a port
for Classroom Navigator on `127.0.0.1` only: `1` followed by `LESSON3_HTTP_PORT` (`13002` for
`3002`). So `LESSON3_HTTP_PORT` can have at most four digits. Never point a proxy at that port.
With an empty proxy list, forwarded client addresses from the host proxy are not trusted.

A public instance with an empty database needs a restored backup or one deliberate setup start.
Keep the new instance private during setup. After the first deploy has run the migrations, add
`ALLOW_FIRST_USER_BOOTSTRAP=1` to its `.env` and run
`docker compose up -d --no-deps --force-recreate app` from its directory. Create the first Site
Administrator at `/login`. Remove the line from `.env` and run
`docker compose up -d --no-deps --force-recreate app` again before opening the site to visitors.

**Only the images carrying app source are rebuilt** (`app`, `migrate`). `gotenberg` is rebuilt only when
the git tree hash of `gotenberg/` differs from the one recorded on the existing image (a build label, see
`docker-compose.yml`) — the script prints which branch it took. Because the comparison is against the
**image** rather than git history, it stays correct across retries: a failed build writes no label, so
re-running rebuilds instead of silently reusing a stale sidecar.

`FORCE_SIDECAR_BUILD=1` rebuilds it even when it matches (e.g. to refresh the bundled fonts). That is
also the RECOVERY path: `gotenberg/Dockerfile` pins the base by digest and the font package by version, so
the sidecar reproduces from source. There is no old image to fall back to — don't plan on one.

The font install **retries with backoff (5 attempts) and then asserts the package configured and Arial is
actually registered**, so a flaky mirror no longer fails the build on first contact. That retry is the real
fix; the skip logic above only keeps an *unchanged* sidecar off the deploy path. There is deliberately no
"skip a mismatched sidecar" flag: skipping a genuinely changed sidecar would ship app code against a
mismatched image, and for a missing image it wouldn't even work (`up -d --no-build` fails loudly instead of
silently building it).

Do not copy a previously recorded sidecar hash into an operating decision. The script measures the
current checkout and installed image every run, then prints whether it skipped or rebuilt Gotenberg.
The 2026-07-27 metadata-only provenance recovery remains historical context in `DECISIONS.md`; it is
not evidence about the image currently installed on a particular box.

Schema changes must arrive on `main` with generated types and migrations committed. Generate them in
the pinned Node 24 dependency container before merge (`scripts/in-deps.sh -- npm run generate:types`
and the repository's migration workflow); the normal Rock deploy applies committed migrations through
the `migrate` service. Do not improvise host-Node Payload code generation on the production box.

### After any deploy touching edit recovery: verify the cascade on THIS box

Registering the `edit-recovery` collection made two hooks run on **every version delete and every user
delete**, against a table only its migration creates. CI covers the behaviour and `docker-compose.yml`
gates `app` on `migrate` completing, so the ordinary deploy path cannot ship the app without the
schema. What neither can see is one particular database that has drifted, been restored from a stale
dump, or been migrated by hand — which is what this checks.

Read-only, safe on a live box at any time:

```bash
cd /srv/lesson3 && docker compose run --rm migrate npx payload run scripts/verify-edit-recovery-cascade.ts
```

It reports the table, the compound unique index the fencing protocol depends on, and that both cascade
queries execute against real rows.

`APPLY=1` additionally runs the full drill — create a throwaway version, seed a real recovery row,
delete it through Payload, confirm the row went with it. ⚑ **That WRITES to production data.** It
cleans up after itself including after a failed assertion, but it does briefly put a
`ZZ_DEPLOY_VERIFY_` version on a real plan, so run it when nobody is browsing. `APPLY=1` must go
inside the container with `-e`, as above:

```bash
cd /srv/lesson3 && docker compose run --rm -e APPLY=1 migrate npx payload run scripts/verify-edit-recovery-cascade.ts
```

Exits non-zero on any failed check, so it can gate a script.

### Background jobs stopped: reset the scheduler's statistics

**Symptoms:** nothing runs from the job queue. Uncached exports never finish, emailed exports and
password-reset emails never arrive, and drafts stop expiring. The app log repeats
`Error in job queue cron job handler` every few seconds, usually with a date-parsing message.

**Cause:** Payload keeps scheduler metadata in a hidden `payload-jobs-stats` record. Its timer
schedules work *before* running the queue on each tick. If that metadata is malformed, scheduling
throws first and the queue never runs. Restarting does not help, because the value lives in the
database. Since 2026-10-24 the API refuses all writes to that record (audit F-C22-001,
`app/src/access/generatedSurfaces.ts`), so a malformed value can only come from a database edit or
a Payload defect.

**Fix:** clear the statistics. The scheduler rebuilds them on its next tick, and queued work then
runs. Nothing else is lost, because the record holds only "when did each schedule last fire". Run from
the repo root:

```bash
cd /srv/lesson3 && docker compose exec postgres psql -U lesson3 -d lesson3 \
  -c "UPDATE payload_jobs_stats SET stats = NULL;"
```

**Verify:** within a few seconds the log error stops and `Running N jobs` lines appear. A pending
export completes. Then, as a Site Administrator, `GET /api/globals/payload-jobs-stats` shows fresh
`lastScheduledRun` times.

**Afterwards, find out how the value got there.** The API cannot write it, so check recent
database access and the Payload version before closing the incident.

### One-off: clear stored editor collapse preferences

Run ONCE after deploying the collapsed-by-default editor rows (2026-07-25). Without it the change is
invisible to everyone who has opened the version editor before — `initCollapsed` is the last of three
fallbacks in Payload's `isRowCollapsed`, and the stored-preferences tier is gated on mere existence, so
any account with saved field preferences never consults it and its rows render expanded.

Run it from the **`migrate` service**, not `app`. The prod `app` image is a minimal Next standalone
without the Payload CLI or `scripts/` source (see the comment on the `migrate` service in
`docker-compose.yml`); `migrate` is built from the Dockerfile's `builder` stage, so it has both. Run
from the repo root, where the compose file lives:

```bash
cd /srv/lesson3 && docker compose run --rm migrate npx payload run scripts/clear-editor-collapse-prefs.ts
```

Reports only. To actually write, pass `APPLY=1` **into the container with `-e`** — a shell prefix would
only set it for the local docker CLI, not for the process inside:

```bash
cd /srv/lesson3 && docker compose run --rm -e APPLY=1 migrate npx payload run scripts/clear-editor-collapse-prefs.ts
```

Idempotent and safe to repeat. New preferences accumulate again as soon as anyone toggles a row — that
is intended.

⚠ **Run it when nobody is editing, and have anyone with the editor open reload afterwards.** The script
reads each preference document, strips the collapse state, and writes the snapshot back, so a
preference saved between those two steps is lost. Worse, an already-open tab holds Payload's in-memory
preference cache and can write the old collapse values straight back after you finish. A quiet moment
plus a reload avoids both; neither is a data-integrity risk (this is UI state), just a wasted run.

It is **surgical**: it strips only `value.fields[<path>].collapsed` and preserves every other stored
preference. It touches only `collection-lesson-bundle-versions-*` keys, so saved LIST columns and sort
order are unaffected. Safe to keep and re-use after go-live — there is no disposable-test-data
assumption baked into it.

**Verify both ways:** a fresh account proves the default works; an account that had used the editor
before proves the clear did. Testing only the fresh one reports success on a no-op.

---

## Structured logging

Payload's `payload.logger` is a **pino** instance — logs are structured JSON. We log errors through it
WITH context (e.g. `generateVersionArtifact` export-job failures), and the level is env-tunable
(`LOG_LEVEL` in `.env`, default `info`). The container log stream is **bounded + rotated by Docker's
json-file driver** (`docker-compose.yml`: `max-size 10m`, `max-file 5` per service) so it can't fill the
disk and recent history is retained.

Deliberately **no error-tracking SaaS** (Sentry etc.): keeps everything on-box, no new dep, nothing to
scrub. *(Amended 2026-07-05, Phase 5 A4: the CAPABILITY now exists and is env-gated — see "Error
tracking" below — but it is **OFF, with no backend chosen**, so this paragraph still describes the
running system. Logs remain the primary on-box stream; with `SENTRY_DSN` unset nothing changes.)* Trade-offs we accept: **no client-side (browser) error capture** —
post-mortems are by grepping the JSON logs; liveness is the heartbeat below, where one is configured.

- Tail live: `docker compose logs -f app` · errors only: `docker compose logs app | grep '"level":50'`
  (`50`=error, `60`=fatal).
- Rotation keeps ~5×10 MB per service; logs reset on container recreation (`up --build`). Durable
  cross-deploy log archival (ship to a file/volume) is a noted follow-up — not built (kept simple).

---

## Error tracking — OFF, optional, no backend chosen (SPEC §11)

The capability shipped in Phase 5 A4 and is **off by default**: the release bundle's `.env.example`
carries `SENTRY_DSN=` empty, and while it is empty every call in `lib/errorTracking.ts` is a no-op. That
is a statement about the shipped default, not a survey of installations — any deployment that sets the
variable turns tracking on. **Nothing needs doing to keep it
that way**, and a local school installation does not need it: Docker's JSON logs cover post-mortems, and
the push heartbeat below covers liveness **once it is set up**. ⚑ That heartbeat is operator setup and is
**not configured on the Rock today** (no `HEALTHCHECK_*` keys in `.env`, no heartbeat cron — verified
2026-09-01), so liveness is currently unmonitored there. Do not read "logs plus heartbeat" as a
description of the running system.

**Two candidate backends have been considered and NEITHER is adopted** (2026-09-01):

- **Self-hosted GlitchTip — rejected.** It would sit on the same box as the app it watches, so a dead
  Rock takes the alerting with it, exactly when it is needed. The drafted stack is preserved in closed
  PR #330 if that trade is ever worth making.
- **Hosted Sentry — not adopted, deliberately deferred.** It solves shared fate but sends error data off
  the box to a third party and needs internet. For a school deployment that is a data-governance
  decision, and it is not a deployment prerequisite, so it stays unmade until something needs it.

⚑ **If it is ever enabled, do not promise what the code cannot deliver.** The context payloads carry ids
and route paths only (`versionId`, `userId`, `messageId`, `kind`, `path`, `routePath`) — but the
exception's own **message and stack** are transmitted, and there is no client-side `beforeSend` scrubber.
An SMTP failure in `passwordResetEmail` can plausibly carry a recipient address inside the error text.
So "no personal data leaves" would be false; the honest claim is that headers and bodies are never
attached. Scrubbing, if it is ever needed, has to happen in the SDK before transmission, not after.

**Entirely opt-in via env** (same pattern as SMTP/backups): with `SENTRY_DSN` unset, every call is a
no-op and the app runs exactly as before. What reports when enabled:

- Unhandled errors in renders / route handlers / server actions (Next `onRequestError` →
  `src/instrumentation.ts`), with route context only — request headers/bodies are deliberately
  dropped, so auth cookies are never attached to a report.
- Job failures (`generateVersionArtifact`, `emailVersionArtifact`, `messagePing`) at their existing
  catch/log seams. ⚑ The **context** we attach is ids only — but the exception's own message and stack
  go with it, unscrubbed, so "no email addresses" is NOT a property of the report. A nodemailer failure
  in `passwordResetEmail` can carry the recipient address in the error text.

**Operator setup (one-time):**
1. **Only if you have decided to enable it** (see above — the default is off): create a project at any
   Sentry-protocol endpoint, hosted or self-hosted, and copy its DSN.
2. Add to the app `.env`: `SENTRY_DSN=https://…` (+ optional `SENTRY_ENVIRONMENT`, default
   `production`).
3. `docker compose up -d app` and confirm a test error arrives (e.g. hit a route that throws in a
   staging window, or temporarily lower a rate limit and watch the event).

No client-side (browser) capture — server-only by design; revisit only if real users report
UI-only failures the server never sees.

---

## Monitoring (push-based heartbeat)

The Rock is Tailscale-only, so we use a **push** (dead-man's-switch) check rather than an external
pinger: the Rock pings OUT on a schedule; if pings stop, the provider alerts. Same mechanism covers
"did the nightly backup run?".

- Provider: a free Healthchecks.io (or similar) check → gives a ping URL.
### One-time setup
1. Create TWO checks at the provider → two ping URLs.
2. In `.env`: `HEALTHCHECK_BACKUP_URL=...` and `HEALTHCHECK_APP_URL=...`.
3. Cron (`crontab -e`):
   ```
   */5 * * * * /srv/lesson3/scripts/heartbeat.sh >> /srv/lesson3/out/heartbeat.log 2>&1
   ```
   (The nightly backup cron already pings the backup check via `backup-db.sh`.)

- **Backup heartbeat:** `backup-db.sh` pings `HEALTHCHECK_BACKUP_URL` on success. Set the check's period
  to ~1 day + a grace window so a missed nightly backup alerts.
- **App-alive heartbeat:** `scripts/heartbeat.sh` probes the app (`HEARTBEAT_APP_URL`, default
  `http://localhost:3001/`) and pings `HEALTHCHECK_APP_URL` ONLY when the app responds — so if the app or
  the box is down, the pings stop and the provider alerts. Set that check's period to ~5–15 min + grace.

---

## Email (SMTP + deliverability)

Outgoing mail — password resets, signup verification, and the content-free "you have a message" ping
— is **opt-in via env**: with `SMTP_HOST` unset the app boots and logs "Email attempted without being
configured" instead of sending (fine for dev). Setting the SMTP vars turns on real delivery. No code,
no migration — it's `.env` + a redeploy. Config lives in `app/src/payload.config.ts` (the
`nodemailerAdapter` block); port 465 selects implicit TLS automatically (`secure: port === 465`).

**Production sender: DreamHost, domain `kenyalessons.org`.** Send from a dedicated mailbox (e.g.
`notifications@kenyalessons.org`) rather than a human `admin@`, and ideally forward that mailbox to
`admin@` so bounces/replies aren't lost. The `.env` block:

```
SMTP_HOST=smtp.dreamhost.com
SMTP_PORT=465
SMTP_USER=notifications@kenyalessons.org
SMTP_PASS=<mailbox password — .env only, never committed>
EMAIL_FROM_ADDRESS=notifications@kenyalessons.org   # keep == SMTP_USER (SPF/DKIM alignment)
EMAIL_FROM_NAME=Boresha Learning                    # display name; overrides the app default
```

Before upgrading an existing installation, check `EMAIL_FROM_NAME` in its `.env` file. If it still
has an earlier product name, set it to `Boresha Learning` so outgoing mail shows the new name. One
account is for both Content Manager and Classroom Navigator, so the email is from Boresha Learning.

DreamHost routes outbound through MailChannels and DKIM-signs automatically — nothing to enable.
`EMAIL_FROM_ADDRESS` must match `SMTP_USER` (a real mailbox; an alias can't authenticate), or
SPF/DKIM alignment breaks.

**Email links (reset + verify) come from `ADMIN_URL`** (fallback `SERVER_URL`), via
`lib/emailLinkBase`. **If BOTH are unset the links render RELATIVE** (`/reset-password?token=…`) and
are unusable from a mail client — hit for real 2026-07-18 when a `.env` edit dropped `ADMIN_URL` and
every reset email shipped a dead link. On the internal host `ADMIN_URL` is the Tailscale URL (clickable
on-tailnet only); **before real users, set it (or `SERVER_URL`) to the PUBLIC URL** or every reset /
verification link points somewhere only tailnet devices can reach. Always send one real reset email
after changing email config and confirm the link is absolute.

**Deliverability — verified 2026-07-18 via DNS (DNS + mail both at DreamHost):**
- **MX** → `mx1/mx2.dreamhost.com` ✓
- **SPF** → `v=spf1 mx include:netblocks.dreamhost.com include:relay.mailchannels.net -all` ✓ (strict)
- **DKIM** → live, auto-published, selector `dreamhost` (`dreamhost._domainkey.kenyalessons.org`) ✓
- **DMARC** → add a TXT record, host `_dmarc`, value
  `v=DMARC1; p=none; rua=mailto:admin@kenyalessons.org` (monitor-only; tighten to
  `p=quarantine`/`reject` later once reports confirm legit mail passes).

**Verify after deploy:** trigger a real email (forgot-password on a known account, or a fresh signup's
verification link) and confirm it lands in the inbox and reads `Boresha Learning
<notifications@kenyalessons.org>`; in Gmail's "Show original" both `SPF` and `DKIM` show **PASS**. A
mail-tester.com run scores SPF/DKIM/DMARC in one shot.

**Not changed on the client (deliberate):** the forgot-password form shows the same "check your inbox"
whether or not the account exists — intentional anti-enumeration (Payload 200s unknown emails). Do NOT
"fix" it to surface send errors: a 5xx only occurs for a KNOWN email, so that would reintroduce an
existence oracle. If a failed *send* must be handled honestly, do it server-side (don't surface send
failures as 5xx), not in the client. See DECISIONS 2026-07-17/18.

## Going public (pre-VPS checklist — Phase 5, 2026-07-05)

The audit's pre-exposure checklist, in execution order. The host-independent code (items marked ✓)
shipped in Phase 5 Track A; what remains here is **operator configuration on the public host**.
`SERVER_URL` is the single public-posture switch: setting it enables strict CSRF AND (when https)
Secure auth cookies AND the empty-users boot guard — the checklist can't be half-applied.

**Standing decisions (2026-07-05, error tracker amended 2026-09-01):** error tracker = **none chosen,
capability OFF** (self-hosted GlitchTip rejected on shared-fate grounds, hosted Sentry deferred as an
external data flow — see "Error tracking" above); `tokenExpiration`
stays 2h under public exposure (ratified — strict CSRF + Secure cookies + SameSite=Lax + auth rate
limits + IdleLogout are the compensating controls); Subject-Admin uniqueness = grant-path lock
(structural index deferred; trigger = assignment write paths multiplying).

1. **TLS + reverse proxy (host decision executes here).** Terminate TLS in front (Caddy is the
   low-config option; nginx/Cloudflare fine too). The proxy must forward `Host` and
   `X-Forwarded-Proto: https`. On a public host, bind port 3001 to loopback or block it at the host/
   cloud firewall so clients cannot bypass the proxy. (The base Compose file intentionally keeps
   3001 reachable for the supported private Tailscale/offline deployment.)
   **A hard request-body ceiling is mandatory at this layer**: application `Content-Length` checks
   are bypassable by an omitted/false header or chunked transfer. The largest legitimate endpoint is
   the Site-Admin batch upload (`209,977,344` bytes including framing: 200 MiB of JSON plus 256 KiB),
   so set a global ceiling just above it (for example nginx `client_max_body_size 201m;`; an existing
   `252m` from before 2026-10-11 still works). Keep the endpoint's smaller application
   checks as defense in depth. Caddy's `request_body { max_size ... }` is acceptable only on Caddy
   v2.10+ (where that directive is currently experimental); validate the installed version before
   using it. Verify both a declared-length and chunked request over the public URL receive `413`
   before reaching application logs.

   Minimal nginx shape (add the host's certificate/listen configuration separately):

   ```nginx
   server {
       client_max_body_size 201m;
       # A large lesson-plan upload is one long request: a real 95-file archive took ~11 s to
       # import on a Mac, so a ~20 MB archive (~255 files) may take a minute or more on a Rock.
       # nginx's default 60 s would answer 504 while the import still completes. Allow 5 minutes.
       proxy_read_timeout 300s;

       location / {
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-Proto https;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_pass http://127.0.0.1:3001;
       }
   }
   ```
   Configure the app's `AUTH_TRUSTED_PROXY_CIDRS` for the actual proxy peers before deploying the
   client-scoped sign-in protection; see [SIGN-IN-PROTECTION.md](SIGN-IN-PROTECTION.md). An empty
   setting treats the proxy as one shared client. This app setting does not install a WAF rule.

2. **Edge rate limiting** at that proxy — connection/request throttles in front of the app-level
   Postgres limiter (which stays; it's the inner wall). Start conservative (e.g. Caddy
   `rate_limit`/nginx `limit_req` ~10 r/s per IP with burst, tighter on `/api/users/login` and
   `/api/users/forgot-password`) and tune from logs.
3. **Create an administrator before opening the site to visitors.** A public instance with an
   empty database needs a restored backup or one deliberate setup start. Keep the site private
   during setup. Add `ALLOW_FIRST_USER_BOOTSTRAP=1` to `.env` and run
   `docker compose up -d --no-deps --force-recreate app`. Create the first Site Administrator at
   `/login`. Remove the line from `.env` and run
   `docker compose up -d --no-deps --force-recreate app` again before opening the site to visitors.
   You can also create the administrator at `/login` on a private instance before setting `SERVER_URL`.
4. **Set `SERVER_URL=https://…` in `.env`** → strict CSRF (Payload Origin/Sec-Fetch allowlist,
   Codex #1) + ✓ Secure auth cookies derive automatically (lib/publicPosture.ts). Note the
   documented trade-off: browsers that send neither Origin nor Sec-Fetch-Site on same-origin
   requests (older Safari ≤16.x) get bounced to login under strict CSRF — acceptable for public
   exposure, revisit only if real users hit it.
5. **Error tracking — decide first (see "Error tracking" above; nothing is adopted today).** If you do
   adopt one, set `SENTRY_DSN` and confirm a test event actually arrives, rather than trusting that the
   variable is set.
6. **Verify, over the public URL:**
   - `curl -sD- https://…/login` → `Content-Security-Policy` with a fresh `'nonce-…'` per
     request ✓ (shipped: `src/proxy.ts` CSP), `Set-Cookie` on login carries `Secure`.
   - Run `test:http`/`test:rock` only on an **isolated staging stack with a disposable database**.
     These suites create/delete fixtures and are not production health checks. Load
     `docker-compose.test.yml`: it supplies the mandatory PDF fixture and both public/private app
     modes. Test the public-URL posture on a disposable staging installation, never the live site.
   - On the live installation, use non-mutating HTTP checks instead: `/login` for headers,
     anonymous `/api/resource-library` for 401, and a known PDF file URL for 200 only if deliberately
     published (401 when the folder is configured but not public, 404 when unconfigured). Verify
     `Content-Type: application/pdf` and `X-Content-Type-Options: nosniff` on a successful PDF.
     Do not copy the test override or its fixture into the installation to make a suite pass.
   - Backups + heartbeat crons live (sections above); Gotenberg image digest-pinned ✓.
7. **Local ARES-server deployments** (SPEC's offline box): keep `SERVER_URL` EMPTY (or http) —
   they stay on the internal posture (Lax-cookie CSRF, no Secure flag over plaintext) by design.
