const fs = require('fs');
const https = require('https');
const os = require('os');
const { spawn } = require('child_process');

// State
// Mobile view of the mosque page: since December 2026 the regular page (without /m/) no longer
// contains confData as plain JSON, the mobile view still does (only under the slug, not id/1234)
const url = 'https://mawaqit.net/nl/m/attaqwa-etten-leur'
const calendarFile = __dirname + '/calendar.json';
let calendar; // the whole year: calendar[month][day] = [fajr, shuruq, dhuhr, asr, maghrib, isha]
let loadedOn;
let lastFetch = 0;
let azanPlaying = false;
let bellPlaying = false;
let volumeScaler = 20;
let rebootEnabled = true;
let monitorsOffScheduled = false;

// the saved year keeps every athan going after a reboot, without internet and when Mawaqit changes its page
try { calendar = JSON.parse(fs.readFileSync(calendarFile, 'utf8')); } catch {}

setInterval(async () => {
    console.log(`Daemon is living: ${new Date().toLocaleString()}`);

    const day = new Date().getDate(); // begins with 1!
    const month = new Date().getMonth(); // begins with 0!

    const today = day + '-' + month + '-' + new Date().getFullYear();
    if (calendar) {
        azanOnDemand(calendar[month][day].toSpliced(1, 1)); // without shuruq
    }

    // refresh once a day; after a failure retry every hour, or every 30 seconds when there are no times yet
    if (loadedOn === today || Date.now() - lastFetch < (calendar ? 60 * 60 : 30) * 1000) {
        return
    }
    lastFetch = Date.now();

    https.get(url, (res) => {
        let html = '';

        res.on('data', chunk => {
            html += chunk;
        });

        res.on('end', () => {
            try {
                const re = new RegExp(/^.*confData\s*=\s*(?<confData>.*);$/m);
                const data = re.exec(html).groups['confData']

                const loaded = JSON.parse(data)['calendar'];
                // never replace a good year with a broken one
                if (loaded.length !== 12 || !loaded.every(m => Object.values(m).length > 27 && Object.values(m).every(t => t.length === 6))) {
                    throw new Error('calendar is incomplete');
                }

                calendar = loaded;
                loadedOn = today;
                console.log('Calendar loaded: ' + today);
                fs.writeFileSync(calendarFile, JSON.stringify(calendar));
            } catch (e) {
                console.error('Failed to parse response as JSON:', e.message);
            }
        });

    }).on('error', (err) => {
        console.log(err)
    });
}, 1000)

function azanOnDemand(prayers) {
    const [minutesUntilNext, minTime] = getMinutesToNextTime(prayers);

    switch (minutesUntilNext) {
        case 0:
            azan(prayers.indexOf(minTime) === 0)
            if (prayers.indexOf(minTime) === 4) {
	        // monitorsOff()
            }
            break;
        case 5:
            if (prayers.indexOf(minTime) === 0) {
                reboot()
            }
            break;
        case 10:
            bell()
    }
}

function azan(fajr=false) {
    if (azanPlaying) {
        return;
    }
    azanPlaying = true;
    setTimeout(() => {
        azanPlaying = false;
        console.log('Azan ended, lock removed')
    }, 5 * 60 * 1000); // 5 minutes lock
    console.log('Azan playing, lock created')

    const file = fajr ? 'fajr' : 'regular';
    const volume = (fajr ? '4' : '1') * volumeScaler;
    spawn('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '100%'])
    spawn('pactl', ['set-sink-volume', 'bluez_output.8D_77_39_84_5A_E5.1', '100%']) // cube can come back quieter after reconnecting
    // stdio 'ignore': unread ffplay status output fills the pipe and ffplay never exits
    spawn('ffplay', ['-nodisp', '-volume', volume, '-autoexit', __dirname + `/azan/${file}.mp3`], { stdio: 'ignore' });
    // Bluetooth speakers play their own file (azan2/) via PipeWire sink athan_bluetooth (silent when they are off)
    const env = { ...process.env, SDL_AUDIODRIVER: 'pulseaudio', PULSE_SINK: 'athan_bluetooth' };
    spawn('ffplay', ['-nodisp', '-volume', volume, '-autoexit', __dirname + `/azan2/${file}.mp3`], { env, stdio: 'ignore' });
}

function bell() {
    if (bellPlaying) {
        return;
    }
    bellPlaying = true;
    setTimeout(() => {
        bellPlaying = false;
        console.log('Bell ended, lock removed')
    }, 2 * 60 * 1000); // 2 minutes lock
    console.log('Bell playing, lock created')

    const volume = 2 * volumeScaler;
    spawn('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '100%'])
    spawn('ffplay', ['-nodisp', '-volume', volume, '-autoexit', __dirname + '/azan/buzzer.wav'], { stdio: 'ignore' });
}

function getMinutesToNextTime(times) {
//    const now = new Date('11-29-2026 14:18:30');
    // const now = new Date('02-01-2026 7:02:30');
    const now = new Date();

    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    let minDiff = Infinity;
    let minTime = '00:00';

    for (const time of times) {
        const [hours, minutes] = time.split(":").map(Number);
        const timeInMinutes = hours * 60 + minutes;

        let diff = timeInMinutes - currentMinutes;
        if (diff < 0) {
            // if time already passed, add 24 hours
            diff += 24 * 60;
        }

        if (diff < minDiff) {
            minDiff = diff;
            minTime = time;
        }
    }

    return [minDiff, minTime];
}

function monitorsOff() {
    if (monitorsOffScheduled) {
        return;
    }
    monitorsOffScheduled = true;
    console.log('Monitors off scheduled in 5 minutes')

    setTimeout(() => {
        monitorsOffScheduled = false;
        console.log('Turning monitors off')
        spawn('/home/abdullah/bin/monitors_off.sh', { stdio: 'ignore' });
    }, 15 * 60 * 1000);
}

function reboot() {
    // the Pi is back within the same minute: without the uptime check it reboots again
    if (!rebootEnabled || os.uptime() < 10 * 60) {
        return;
    }

    spawn('reboot');
}
