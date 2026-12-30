"""The mix (mix.py, features/audio-mix.clan): the duck envelope and the speech windows as arithmetic, then real
ffmpeg on made sounds: exact length, loudness, true peak, how far and when the music goes down, silence, mono and
44.1 kHz files, a file that is not sound, stems, a line past the end, a line sped up, loops, and a film with and
without a mix."""

from __future__ import annotations

import json
import math
import shutil
import subprocess
import wave
from array import array
from pathlib import Path

import pytest

import mix
import stitch
import timeline

HERE = Path(__file__).parent
CONTRACTS = HERE.parents[1] / "contracts"
needs_ffmpeg = pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="needs ffmpeg and ffprobe")
RATE = 48000
D = mix.RULES["duck"]


# --- arithmetic ---

CASES = json.loads((CONTRACTS / "examples" / "audio-duck.json").read_text())["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_duck_envelope_is_the_shared_example(case):
    got = mix.duck_points([(w["fromS"], w["toS"]) for w in case["windows"]], case["depthDb"])
    want = [(p["atS"], p["db"]) for p in case["points"]]
    assert len(got) == len(want)
    for (t, v), (t1, v1) in zip(got, want):
        assert abs(t - t1) < 1e-3 and abs(v - v1) < 2e-3


def test_the_bed_is_down_for_every_word_and_never_jumps():
    windows = [(0.3, 1.1), (1.4, 2.0), (2.5, 3.0), (3.52, 4.0), (4.9, 5.2), (9.0, 9.4)]
    pts = mix.duck_points(windows, -12)
    assert [t for t, _ in pts] == sorted(t for t, _ in pts)
    for a, b in windows:
        for k in range(11):
            assert mix.at_time(pts, a + (b - a) * k / 10) == pytest.approx(-12, abs=0.01)
    assert mix.at_time(pts, 7) == 0
    assert mix.at_time(pts, 9.0 - D["aheadS"] - 0.01) == 0


def test_an_envelope_is_exact_samples_at_the_level_of_each_point():
    pts = mix.duck_points([(1.0, 2.0)], -12)
    env = mix.envelope(pts, 3 * RATE, mix._gain)
    assert len(env) == 3 * RATE
    assert env[0] == 1.0 and env[-1] == 1.0
    assert 20 * math.log10(env[round(1.5 * RATE)]) == pytest.approx(-12, abs=0.01)
    assert len(mix.envelope([], 100, mix._gain)) == 100
    assert len(mix.envelope(pts, RATE, mix._gain)) == RATE  # an envelope running past the end


def test_speech_is_found_with_its_breaths_and_soft_ends_kept():
    levels = [-90.0] * 50 + [-52.0] * 8 + [-20.0] * 100 + [-80.0] * 10 + [-22.0] * 60 + [-80.0] * 60 + [-20.0] * 40 + [-90.0] * 70
    words, keep = mix.find_speech(levels)
    assert len(words) == 2  # 0.1 s is inside a word, 0.6 s is a pause
    assert words[0][0] == pytest.approx(0.58 - 0.02) and words[1][1] == pytest.approx(3.28 + 0.05)
    assert keep[0] == pytest.approx(0.50 - 0.05)  # the soft start stays
    assert mix.find_speech([-90.0] * 100) == ([], None)
    assert mix.find_speech([]) == ([], None)


def test_a_noisy_recording_is_not_all_speech():
    words, _ = mix.find_speech([-40.0] * 100 + [-18.0] * 100 + [-40.0] * 100)
    assert words == [(pytest.approx(0.98), pytest.approx(2.05))]


def test_a_bus_goes_down_whichever_sign_it_is_written_with():
    assert mix.under_db({"musicUnderDb": 9}, "music") == mix.under_db({"musicUnderDb": -9}, "music") == -9
    assert mix.under_db({}, "effects") == -8
    assert mix.under_db({"musicUnderDb": 0}, "music") == 0


def test_nothing_is_lifted_out_of_silence_and_a_click_is_held_by_its_peak():
    assert mix.layer_gain("music", -70, -70, -120, 10) == 0
    assert mix.layer_gain("music", -31, -30, -20, 10) == 10
    assert mix.layer_gain("effects", -50, -40, -2, 0.2) == pytest.approx(mix.RULES["base"]["peakCeiling"] + 2)


def test_only_a_voice_is_sped_up_and_only_a_little():
    assert mix.speed_of({"id": "a", "bus": "voice"}) == mix.speed_of({"id": "a", "bus": "music", "speed": 1}) == 1
    assert mix.speed_of({"id": "a", "bus": "voice", "speed": 1.06}) == 1.06
    for bus, speed in (("voice", 1.07), ("voice", 0.99), ("voice", 0), ("voice", "1.05"), ("voice", math.nan), ("music", 1.03)):
        with pytest.raises(mix.BadLayer) as e:
            mix.speed_of({"id": "a", "bus": bus, "speed": speed})
        assert e.value.facts == {"code": "bad_layer", "layer": "a"}


# --- real ffmpeg on made sounds ---

def ff(*args) -> str:
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-y", *map(str, args)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stderr


def tone(path: Path, seconds: float, hz: int = 440, rate: int = RATE, channels: int = 2, db: float = -20) -> Path:
    ff("-f", "lavfi", "-i", f"sine=f={hz}:d={seconds}:r={rate}", "-af", f"volume={db + 18}dB", "-ac", channels, path)
    return path


def talk(path: Path, seconds: float, lead: float = 0.0, tail: float = 0.0, rate: int = RATE, channels: int = 1, db: float = 0,
         seed: int = 7) -> Path:
    """Noise with the shape of talk: syllables four times a second, silence before and after."""
    ff("-f", "lavfi", "-i", f"anoisesrc=c=pink:d={seconds}:a=0.5:r={rate}:seed={seed}",
       "-af", f"volume='0.2+0.8*abs(sin(2*PI*2*t))':eval=frame,volume={db}dB,adelay={round(lead * 1000)}:all=1,apad=pad_dur={tail}",
       "-ac", channels, path)
    return path


def samples(path: Path) -> array:
    """The left side of a WAV."""
    with wave.open(str(path)) as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (RATE, 2, 2)
        a = array("h")
        a.frombytes(w.readframes(w.getnframes()))
    return a[::2]


def level(s: array, a: float, b: float) -> float:
    part = s[round(a * RATE):round(b * RATE)]
    return 10 * math.log10(max(math.sumprod(part, part) / (len(part) * 32768.0 ** 2), 1e-12))


def bs1770(path: Path) -> float:
    """Integrated loudness written out from ITU-R BS.1770-4 (its 48 kHz coefficients, both gates), to check the
    mix's meter against something else. ffmpeg's loudnorm is no judge: its first measure reads 0.3 LU low."""
    with wave.open(str(path)) as w:
        a = array("h")
        a.frombytes(w.readframes(w.getnframes()))
    power = []
    for c in range(2):
        x = [v / 32768 for v in a[c::2]]
        for b0, b1, b2, a1, a2 in ((1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585),
                                   (1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621)):
            x1 = x2 = y1 = y2 = 0.0
            for i, v in enumerate(x):
                y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
                x2, x1, y2, y1 = x1, v, y1, y
                x[i] = y
        power.append([math.sumprod(x[i:i + 19200], x[i:i + 19200]) / 19200 for i in range(0, len(x) - 19199, 4800)])

    def lufs(p: float) -> float:
        return -0.691 + 10 * math.log10(max(p, 1e-12))
    blocks = [p for p in map(sum, zip(*power)) if lufs(p) > -70]
    gate = lufs(sum(blocks) / len(blocks)) - 10
    loud = [p for p in blocks if lufs(p) > gate]
    return lufs(sum(loud) / len(loud))


def heard(path: Path) -> dict:
    """Loudness by bs1770, true peak by loudnorm's meter: neither is the one the mix uses."""
    wav = path.with_name(path.name + ".heard.wav")
    ff("-i", path, "-vn", "-c:a", "pcm_s16le", wav)
    log = ff("-i", wav, "-af", "loudnorm=print_format=json", "-f", "null", "-")
    return {"i": bs1770(wav), "tp": float(json.loads(log[log.rindex("{"):log.rindex("}") + 1])["input_tp"])}


def go(tmp: Path, layers: list[dict], length: float | None = 10, target=None, **more) -> tuple[dict, Path]:
    out = tmp / "out"
    out.mkdir(exist_ok=True)
    top = {k: more.pop(k) for k in ("stems", "stemKeys", "mp3Key") if k in more}
    event = {"jobId": "job_mix0000001", "mode": "audio", "outKey": "ad.wav", "resultKey": "ad.json", **top,
             "mix": {"target": target or {"i": -16, "tp": -1}, "layers": layers, **more}}
    if length is not None:
        event["lengthS"] = length
    kept = {}
    res = stitch.run(event, get=lambda key, dest: shutil.copy(tmp / key, dest), put=lambda key, src, mime: shutil.copy(src, out / key),
                     put_json=lambda k, d: kept.update(d), ffmpeg="ffmpeg", ffprobe="ffprobe")
    assert res == kept
    json.dumps(res, allow_nan=False)
    return res, out


def layer(id: str, bus: str, key: str, at: float = 0, **more) -> dict:
    return {"id": id, "bus": bus, "key": key, "atS": at, "gainDb": 0, **more}


@pytest.fixture(scope="module")
def media(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("sounds")
    talk(tmp / "line.wav", 2, lead=0.4, tail=0.6)
    talk(tmp / "line44.mp3", 2, lead=0.4, tail=0.6, rate=44100, db=-14)
    tone(tmp / "music.wav", 14)
    tone(tmp / "music44.wav", 14, rate=44100, channels=1, db=-32)
    ff("-f", "lavfi", "-i", f"anoisesrc=c=white:d=0.4:a=0.8:r={RATE}:seed=3", "-af", "afade=t=out:d=0.4", tmp / "hit.wav")
    ff("-f", "lavfi", "-i", f"anullsrc=r={RATE}:cl=stereo", "-t", "4", tmp / "silence.wav")
    (tmp / "bad.mp3").write_bytes(b"this is not a sound at all" * 50)
    return tmp


BED = [layer("vo1", "voice", "line.wav", 2), layer("bed", "music", "music.wav")]


@needs_ffmpeg
@pytest.mark.parametrize("target", [{"i": -14, "tp": -1}, {"i": -16, "tp": -1}, {"i": -23, "tp": -1}])
@pytest.mark.parametrize("length", [10, 7.3337])
def test_it_is_the_exact_length_and_loudness(media, target, length):
    res, out = go(media, [*BED, layer("vo2", "voice", "line44.mp3", 5), layer("hit", "effects", "hit.wav", 4.4)], length, target)
    assert res["ok"], res
    assert len(samples(out / "ad.wav")) == round(length * RATE)
    r = res["report"]
    assert r["checks"] == {"length": True, "loudness": True, "peak": True, "clear": True}, r
    got = heard(out / "ad.wav")
    assert abs(got["i"] - target["i"]) <= 0.5 and got["tp"] <= target["tp"] + 0.05
    assert abs(got["i"] - r["lufs"]) <= 0.15 and abs(got["tp"] - r["truePeak"]) <= 0.2
    assert r["voiceOverMusicDb"] >= 10
    assert float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=bit_rate", "-of", "csv=p=0", str(out / "ad.mp3")],
                                capture_output=True, text=True).stdout) == 192000


@needs_ffmpeg
def test_peaky_sound_is_held_under_the_true_peak(media):
    ff("-f", "lavfi", "-i", f"aevalsrc='0.9*exp(-60*mod(t,0.5))*sin(2*PI*11000*t+0.7)+0.02*sin(2*PI*300*t)':d=8:s={RATE}",
       media / "clicks.wav")
    res, out = go(media, [layer("a", "music", "clicks.wav")], 8, {"i": -14, "tp": -1})
    got = heard(out / "ad.wav")
    assert got["tp"] <= -0.95, got
    assert res["report"]["checks"]["peak"]
    assert res["report"]["checks"]["loudness"] == (abs(res["report"]["lufs"] + 14) <= 0.5)  # said as it is, either way


@needs_ffmpeg
@pytest.mark.parametrize("depth", [-12, -6])
def test_the_music_goes_down_by_its_depth_ahead_of_the_words_and_back_after(media, depth):
    res, out = go(media, BED, 10, stems=True, musicUnderDb=depth)
    s = samples(out / "ad-music.wav")
    (w,) = res["report"]["speech"]
    assert w["fromS"] == pytest.approx(2.03, abs=0.04) and w["toS"] == pytest.approx(4.1, abs=0.06)  # trimmed: words at atS
    up = level(s, 0.5, 1.8)
    assert level(s, 2.5, 3.9) - up == pytest.approx(depth, abs=0.3)
    assert level(s, w["fromS"], w["fromS"] + 0.05) - up == pytest.approx(depth, abs=0.5)      # down as they start
    assert level(s, w["fromS"] - 0.17, w["fromS"] - 0.15) - up == pytest.approx(0, abs=0.3)   # not before
    assert level(s, w["fromS"] - 0.08, w["fromS"] - 0.06) - up == pytest.approx(depth / 2, abs=1.5)
    assert level(s, w["toS"], w["toS"] + 0.04) - up == pytest.approx(depth, abs=0.5)          # held
    assert level(s, w["toS"] + 0.42, w["toS"] + 0.6) - up == pytest.approx(0, abs=0.3)        # back


@needs_ffmpeg
def test_effects_go_down_eight_and_the_music_gives_up_the_words_range(media):
    tone(media / "high.wav", 10, hz=2500)
    tone(media / "low.wav", 10, hz=200)
    dip = {}
    for name in ("high", "low"):
        _, out = go(media, [layer("vo1", "voice", "line.wav", 2), layer("bed", "music", f"{name}.wav"), layer("air", "effects", "low.wav")],
                    8, stems=True)
        s, e = samples(out / "ad-music.wav"), samples(out / "ad-effects.wav")
        dip[name] = level(s, 2.5, 3.9) - level(s, 5, 7)
        assert level(e, 2.5, 3.9) - level(e, 5, 7) == pytest.approx(-8, abs=0.3)
    assert dip["low"] == pytest.approx(-12, abs=0.3)
    assert dip["high"] == pytest.approx(-12 + D["dip"]["db"], abs=0.4)


@needs_ffmpeg
def test_quiet_and_loud_lines_come_out_level_mono_44k_or_not(media):
    res, out = go(media, [layer("a", "voice", "line.wav", 0.5), layer("b", "voice", "line44.mp3", 4)], 7, stems=True)
    s = samples(out / "ad-voice.wav")
    assert level(s, 0.7, 2.4) - level(s, 4.2, 5.9) == pytest.approx(0, abs=1)
    assert res["report"]["voiceOverMusicDb"] is None and res["report"]["checks"]["clear"]
    res, _ = go(media, [layer("a", "voice", "line.wav", 1), layer("m", "music", "music44.wav")], 6)
    assert all(res["report"]["checks"].values()), res


@needs_ffmpeg
def test_two_files_of_other_rates_land_at_the_same_moment(media):
    for name, rate, ch in (("click48.wav", 48000, 2), ("click44.mp3", 44100, 1)):
        ff("-f", "lavfi", "-i", f"aevalsrc='if(between(t,0.5,0.52),0.7*sin(2*PI*1000*t),0)':d=1:s={rate}", "-ac", ch, media / name)
    onset = {}
    for key in ("click48.wav", "click44.mp3"):
        _, out = go(media, [layer("c", "effects", key, 1)], 3)
        s = samples(out / "ad.wav")
        top = max(map(abs, s))
        onset[key] = next(i for i, v in enumerate(s) if abs(v) > top / 2) / RATE
    assert onset["click48.wav"] == pytest.approx(1.5, abs=0.002)
    assert onset["click44.mp3"] == pytest.approx(1.5, abs=0.005)


@needs_ffmpeg
def test_silence_and_no_layers_stay_silent_and_say_so(media):
    for layers in ([layer("a", "music", "silence.wav"), layer("v", "voice", "silence.wav")], []):
        res, out = go(media, layers, 5)
        assert res["ok"], res
        assert not any(samples(out / "ad.wav")) and len(samples(out / "ad.wav")) == 5 * RATE
        assert res["report"]["lufs"] == -70 and res["report"]["checks"]["loudness"] is False
        assert res["report"]["speech"] == [] and res["detail"]["silent"]
    res, _ = go(media, [], None)
    assert not res["ok"] and "no sound" in res["error"]


@needs_ffmpeg
def test_a_file_that_is_not_sound_names_its_layer(media):
    res, _ = go(media, [*BED, layer("sfx9", "effects", "bad.mp3", 1)])
    assert (res["ok"], res["code"], res["layer"]) == (False, "bad_layer", "sfx9")
    assert "/" not in res["error"]
    res, _ = go(media, [layer("gone", "music", "missing.wav")])
    assert res["code"] == "bad_layer" and res["layer"] == "gone"


@needs_ffmpeg
def test_stems_are_one_file_a_bus_as_long_as_the_mix_and_add_up_to_it(media):
    keys = {"voice": "v.wav", "effects": "e.wav", "music": "m.wav"}
    res, out = go(media, [*BED, layer("hit", "effects", "hit.wav", 6)], 8, stemKeys=keys)
    assert {b: s["key"] for b, s in res["stems"].items()} == keys
    parts = [samples(out / k) for k in keys.values()]
    whole = samples(out / "ad.wav")
    assert {len(p) for p in parts} == {len(whole)} == {8 * RATE}
    added = array("h", [max(-32768, min(32767, a + b + c)) for a, b, c in zip(*parts)])
    assert level(added, 0, 8) == pytest.approx(level(whole, 0, 8), abs=1)  # but for the glue
    assert level(parts[1], 0, 5.9) < -80
    assert "stems" not in go(media, BED, 8)[0]


@needs_ffmpeg
def test_a_line_past_the_end_is_whole_and_reported(media):
    res, out = go(media, [layer("bed", "music", "music.wav"), layer("a", "voice", "line.wav", 4)], 5, stems=True)
    r = res["report"]
    assert r["checks"]["length"] is False
    assert r["overS"] == pytest.approx(1.1, abs=0.08)
    assert r["seconds"] > 5 + r["overS"]
    assert r["speech"][-1]["toS"] == pytest.approx(5 + r["overS"], abs=0.02)
    s = samples(out / "ad-voice.wav")
    assert level(s, 5.6, 5.95) > -35  # still talking
    assert level(samples(out / "ad-music.wav"), 5.5, 5.8) > -50  # with its music still under it
    fits, _ = go(media, [layer("a", "voice", "line.wav", 2.8)], 5)  # its file is longer than the ad, its words are not
    assert fits["report"]["checks"]["length"] and "overS" not in fits["report"] and fits["report"]["seconds"] == 5


@needs_ffmpeg
@pytest.mark.parametrize("treat", [True, False])
def test_a_line_sped_up_is_shorter_at_the_same_pitch_and_measured_so(media, treat):
    tone(media / "say.wav", 4, hz=440, channels=1)

    def said(**more):
        res, out = go(media, [layer("a", "voice", "say.wav", 1, inS=1, treat=treat, **more)], 6)
        assert res["ok"], res
        (w,) = res["report"]["speech"]
        return w["toS"] - w["fromS"], samples(out / "ad.wav")

    plain, _ = said()
    fast, s = said(speed=1.06)
    pad = mix.RULES["speech"]["padBeforeS"] + mix.RULES["speech"]["padAfterS"]
    assert plain == pytest.approx(3, abs=pad + 0.02)  # inS is the sound's own time, before speed
    assert plain - fast == pytest.approx(3 - 3 / 1.06, abs=0.04)
    part = s[2 * RATE:3 * RATE]
    assert sum(a < 0 <= b for a, b in zip(part, part[1:])) == pytest.approx(440, abs=4)
    for bad in (1.2, 0.9):
        res, _ = go(media, [layer("a", "voice", "say.wav", 1, speed=bad)], 6)
        assert (res["ok"], res["code"], res["layer"]) == (False, "bad_layer", "a")


@needs_ffmpeg
def test_a_loop_runs_to_its_time_without_a_gap_and_a_cut_sound_fades(media):
    ff("-f", "lavfi", "-i", f"anoisesrc=c=pink:d=3:a=0.3:r={RATE}:seed=5", "-af", "afade=t=in:d=0.4,afade=t=out:st=2.6:d=0.4", media / "air.wav")
    res, out = go(media, [layer("air", "effects", "air.wav", 1, loopToS=9)], 10)
    s = samples(out / "ad.wav")
    assert level(s, 0, 0.99) < -80 and level(s, 9.02, 10) < -80
    steps = [level(s, 1.6 + k * 0.2, 1.8 + k * 0.2) for k in range(35)]
    assert max(steps) - min(steps) < 4, steps
    _, out = go(media, [layer("m", "music", "music.wav")], 6)
    s = samples(out / "ad.wav")
    assert level(s, 5.95, 6) < level(s, 2, 3) - 15


@needs_ffmpeg
def test_a_muted_bus_is_out_and_a_muted_voice_ducks_nothing(media):
    res, out = go(media, BED, 8, stems=True, buses={"voice": {"gainDb": 0, "muted": True}})
    s = samples(out / "ad-music.wav")
    assert res["report"]["speech"] == [] and level(s, 2.5, 3.9) == pytest.approx(level(s, 5, 6), abs=0.1)
    _, out = go(media, BED, 8, stems=True, buses={"music": {"gainDb": -40}})
    assert level(samples(out / "ad.wav"), 5, 6) < -45


@needs_ffmpeg
def test_treat_false_leaves_a_line_as_it_was_recorded(media):
    res, _ = go(media, [layer("a", "voice", "line.wav", 1, treat=False)], 6)
    assert res["report"]["speech"][0]["fromS"] == pytest.approx(1.4 - 0.02, abs=0.05)  # not trimmed
    assert all(res["report"]["checks"].values())


@needs_ffmpeg
def test_the_command_line(media, tmp_path):
    spec = {"lengthS": 6, "stems": True, "mix": {"target": "radio", "layers": [
        {"id": "a", "bus": "voice", "path": "line.wav", "atS": 1}, {"id": "m", "bus": "music", "path": "music.wav", "atS": 0}]}}
    (media / "spec.json").write_text(json.dumps(spec))
    assert mix.main([str(media / "spec.json"), str(tmp_path / "o")]) == 0
    assert {p.name for p in (tmp_path / "o").iterdir()} == {"mix.wav", "mix.mp3", "voice.wav", "effects.wav", "music.wav", "report.json"}
    assert len(samples(tmp_path / "o" / "mix.wav")) == 6 * RATE
    spec["mix"]["layers"][0]["path"] = "bad.mp3"
    (media / "spec.json").write_text(json.dumps(spec))
    assert mix.main([str(media / "spec.json"), str(tmp_path / "o2")]) == 1


# --- a film ---

def film_clip(path: Path, colour: str, seconds: float, hz: int | None) -> None:
    src = ["-f", "lavfi", "-i", f"color=c={colour}:s=320x180:r=24:d={seconds}"]
    sound = ["-f", "lavfi", "-i", f"sine=f={hz}:d={seconds}:r=44100", "-c:a", "aac", "-shortest"] if hz else []
    ff(*src, *sound, "-c:v", "libx264", "-pix_fmt", "yuv420p", path)


@pytest.fixture(scope="module")
def film(media):
    film_clip(media / "one.mp4", "red", 5, 300)
    film_clip(media / "two.mp4", "blue", 5, 900)
    film_clip(media / "mute.mp4", "lime", 5, None)
    return media


FILM = {"clips": [{"key": "one.mp4", "startS": 0, "inS": 0, "outS": 3}, {"key": "two.mp4", "startS": 3, "inS": 0, "outS": 3},
                  {"key": "mute.mp4", "startS": 6, "inS": 0, "outS": 2}], "lengthS": 8}


def render(tmp: Path, event: dict) -> tuple[dict, Path]:
    out = tmp / "film-out.mp4"
    res = stitch.run({"jobId": "job_mix0000002", "mode": "timeline", "outKey": "ad.mp4", "resultKey": "ad.json", **event},
                     get=lambda key, dest: shutil.copy(tmp / key, dest), put=lambda key, src, mime: shutil.copy(src, out),
                     put_json=lambda k, d: None, ffmpeg="ffmpeg", ffprobe="ffprobe")
    return res, out


def sound_of(path: Path, dest: Path) -> array:
    ff("-i", path, "-vn", "-c:a", "pcm_s16le", "-ar", RATE, "-ac", 2, dest)
    return samples(dest)


def streams(path: Path) -> list[dict]:
    return json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)],
                                     capture_output=True, text=True, check=True).stdout)["streams"]


def picture_hash(path: Path) -> str:
    return subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:v:0", "-c", "copy", "-f", "md5", "-"],
                          capture_output=True, text=True, check=True).stdout


@needs_ffmpeg
def test_a_film_with_a_mix_keeps_its_picture_and_gets_the_sound(film, tmp_path):
    plain, out = render(film, FILM)
    before = shutil.copy(out, tmp_path / "plain.mp4")
    assert plain["ok"] and "report" not in plain
    res, out = render(film, {**FILM, "mix": {"target": {"i": -14, "tp": -1}, "layers": [
        layer("vo", "voice", "line.wav", 3.5), layer("bed", "music", "music.wav")], "native": [{"clip": 1, "gainDb": 0, "mute": True}]}})
    assert res["ok"], res
    assert res["report"]["checks"] == {"length": True, "loudness": True, "peak": True, "clear": True}, res["report"]
    assert res["durationS"] == 8 and res["report"]["seconds"] == 8
    video, audio = streams(out)
    assert (audio["codec_name"], audio["sample_rate"], audio["channels"]) == ("aac", "48000", 2)
    assert abs(float(audio["duration"]) - float(video["duration"])) <= 1 / 24
    assert picture_hash(out) == picture_hash(before)  # the same frames, copied
    got = heard(out)
    assert abs(got["i"] + 14) <= 0.5 and got["tp"] <= -0.95


@needs_ffmpeg
def test_a_clips_own_sound_keeps_its_gain_mutes_and_goes_down_under_a_voice(film, tmp_path):
    def native(entries, layers=()):
        res, out = render(film, {**FILM, "mix": {"target": {"i": -23, "tp": -1}, "layers": list(layers), "native": entries}})
        assert res["ok"], res
        return res, sound_of(out, tmp_path / "s.wav")

    _, s = native([])
    assert level(s, 0.5, 2.5) - level(s, 3.5, 5.5) == pytest.approx(0, abs=1)
    assert level(s, 6.2, 7.8) < -70  # a clip with no sound
    _, s = native([{"clip": 1, "gainDb": -9, "mute": False}])
    assert level(s, 3.5, 5.5) - level(s, 0.5, 2.5) == pytest.approx(-9, abs=1.2)
    _, s = native([{"clip": 1, "gainDb": 0, "mute": True}])
    assert level(s, 3.5, 5.5) < -70 < level(s, 0.5, 2.5)
    quiet, _ = native([])
    under, _ = native([], [layer("vo", "voice", "line.wav", 0.2), layer("vo2", "voice", "line.wav", 3.2)])
    assert under["detail"]["buses"]["native"]["i"] < quiet["detail"]["buses"]["native"]["i"] - 1


def test_a_clips_level_changes_over_its_transition():
    clips = [{"startS": 0, "inS": 0, "outS": 2}, {"startS": 2, "inS": 0, "outS": 2, "transitionIn": {"kind": "dissolve", "s": 0.5}},
             {"startS": 4, "inS": 0, "outS": 2}]
    pts = timeline.native_levels(clips, None, [{"clip": 1, "gainDb": -9}])
    assert [mix.at_time(pts, t) for t in (0, 1.99, 2.25, 2.5, 3.99, 4.01, 6)] == pytest.approx([0, 0, -4.5, -9, -9, 0, 0])
    assert timeline.native_levels(clips, None, [{"clip": 1, "mute": True}]) == []


@needs_ffmpeg
def test_a_line_past_the_films_end_is_reported_and_the_film_keeps_its_length(film):
    res, _ = render(film, {**FILM, "mix": {"target": {"i": -14, "tp": -1}, "layers": [layer("vo", "voice", "line.wav", 7)]}})
    assert res["durationS"] == 8 and res["report"]["seconds"] == 8
    assert res["report"]["checks"]["length"] is False and res["report"]["overS"] == pytest.approx(1.1, abs=0.08)


@needs_ffmpeg
def test_a_track_is_a_music_layer_once(film):
    track = {"key": "music.wav", "startS": 0, "inS": 0, "outS": 8, "gainDb": -6}
    res, _ = render(film, {**FILM, "tracks": [track], "mix": {"target": {"i": -14, "tp": -1}, "layers": []}})
    assert [x["id"] for x in res["detail"]["layers"]] == ["track1"] and res["detail"]["layers"][0]["gain"] == 0
    res, _ = render(film, {**FILM, "tracks": [track], "mix": {"target": {"i": -14, "tp": -1}, "layers": [layer("m", "music", "music.wav")]}})
    assert [x["id"] for x in res["detail"]["layers"]] == ["m"]


@needs_ffmpeg
def test_a_bad_sound_in_a_film_names_its_layer(film):
    mixed = {"target": {"i": -14, "tp": -1}, "layers": [layer("x", "music", "bad.mp3")]}
    for event in ({**FILM, "mix": mixed}, {"mode": None, "clips": [{"key": "one.mp4", "trimS": 2}], "mix": mixed}):
        res, _ = render(film, event)
        assert (res["ok"], res["code"], res["layer"]) == (False, "bad_layer", "x")


@needs_ffmpeg
def test_the_ad_of_shots_takes_a_mix_too(film):
    res, out = render(film, {"mode": None, "clips": [{"key": "one.mp4", "trimS": 2}, {"key": "two.mp4", "trimS": 2}],
                             "mix": {"target": {"i": -14, "tp": -1}, "layers": [layer("m", "music", "music.wav")]}})
    assert res["ok"] and all(res["report"]["checks"].values()), res
    assert [s["codec_type"] for s in streams(out)] == ["video", "audio"]


def test_with_no_mix_the_films_command_is_what_it_was():
    """snapshots/timeline_command.json was written from timeline.py before the mix was added."""
    want = json.loads((HERE / "snapshots" / "timeline_command.json").read_text())
    clips = [{"path": "a.mp4", "audio": True, "startS": 0, "inS": 0.5, "outS": 3, "speed": 1.25, "fadeInS": 0.5},
             {"path": "b.mp4", "startS": 2, "inS": 0, "outS": 2, "transitionIn": {"kind": "dissolve", "s": 0.5}},
             {"path": "c.png", "still": True, "startS": 4.5, "inS": 0, "outS": 1}]
    texts = [{"path": "t.png", "fromS": 1, "toS": 2, "fadeInS": 0.25}]
    card = {"path": "card.png", "s": 1}
    tracks = [{"path": "t.mp3", "startS": 0.5, "inS": 1, "outS": 4, "gainDb": -6}]
    assert timeline.build_command("ffmpeg", clips, texts, card, (640, 360), "out.mp4") == want["plain"]
    assert timeline.build_command("ffmpeg", clips, texts, card, (640, 360), "out.mp4", tracks=tracks) == want["tracks"]
