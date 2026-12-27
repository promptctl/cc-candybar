// Feed the host's boot JSON on stdin. Run against the staged index.html.
import AppKit
import WebKit

func fail(_ message: String) -> Never {
    fputs("WebKit page check: \(message)\n", stderr)
    exit(1)
}

final class Check: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    let boot: [String: Any]
    var committed = [Int]()
    var pressed = false
    var checked = false

    init(_ boot: [String: Any]) { self.boot = boot }

    private func finish() {
        if checked && pressed && committed == [1, 2] {
            print("WebKit loaded the renderer and font, painted two revisions and resolved a press on the second.")
            exit(0)
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let event = message.body as? [String: Any], let kind = event["kind"] as? String else {
            fail("malformed page event")
        }
        switch kind {
        case "presented":
            guard let revision = event["revision"] as? Int else { fail("missing revision") }
            committed.append(revision)
        case "press":
            pressed = event["revision"] as? Int == 2 && event["at"] as? [String: Int] == ["row": 0, "run": 1]
                && event["ctrl"] as? Bool == true
        default: fail("unexpected event \(event)")
        }
        finish()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // [LAW:behavior-not-structure] Exercise the shipped page with its real file URL and CSP.
        let script = """
        // Only this standalone probe boots the renderer in the panel page.
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'renderer.js';
            script.onload = resolve;
            script.onerror = () => reject(new Error('could not load renderer.js'));
            document.head.append(script);
        });
        const engine = CandybarRenderer.mainRendererOf(boot);
        if (engine.kind !== 'built') throw new Error(JSON.stringify(engine));
        function checkFonts(target) {
            const family = getComputedStyle(target).fontFamily;
            if (!family.includes('Candybar JetBrains Mono')) throw Error('Unexpected font ' + family);
            const glyph = document.createElement('canvas');
            glyph.width = glyph.height = 48;
            const pen = glyph.getContext('2d');
            for (const style of ['normal', 'bold', 'italic', 'italic bold']) {
                pen.font = style + ' 32px ' + family;
                if (!document.fonts.check(pen.font)) throw Error('Unloaded font ' + pen.font);
                const pictures = new Set();
                for (const icon of ['\u{f00e4}', '\u{eaaf}', '\u{f0143}', '\u{f013f}', '\u{f0dbc}', '\u{e0b0}']) {
                    pen.clearRect(0, 0, 48, 48);
                    pen.fillText(icon, 4, 36);
                    const pixels = pen.getImageData(0, 0, 48, 48).data;
                    if (!pixels.some(value => value)) throw Error('Empty glyph ' + icon);
                    pictures.add(glyph.toDataURL());
                }
                if (pictures.size !== 6) throw Error('Missing or duplicate glyphs in ' + pen.font);
            }
        }
        let failure;
        console.error = (...args) => { failure = args.join(' '); };
        for (const revision of [1, 2]) {
            window.present({ kind: 'frame', revision, rows: [{ runs: [
                { text: 'door ', clickable: false, attrs: [] },
                { text: 'wheel ' + revision, clickable: true, action: 'wheel', attrs: ['reverse', 'bold'],
                  fg: '#ff0000', bg: '#00ff00', underline: 'curly' }
            ] }] });
            while(document.querySelector('main').dataset.presented !== String(revision)) {
                if (failure) throw Error(failure);
                await new Promise(resolve => setTimeout(resolve,10));
            }
            const target = document.querySelector('button:enabled');
            if (revision === 1) checkFonts(target);
            const {x,y,width,height}=target.getBoundingClientRect();
            const canvas=document.querySelector('[data-motion-view]');
            if(!canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((v,i)=>i%4===3&&v))
                throw new Error('empty panel');
            if (target.textContent !== 'wheel ' + revision || target.dataset.action !== 'wheel'
                || target.style.color !== 'rgb(0, 255, 0)' || target.style.textDecorationStyle !== 'wavy'
                || !target.classList.contains('bold')) throw new Error('incorrect styled control: ' + target.outerHTML);
            if (revision === 2) target.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, ctrlKey: true,clientX:x+width/2,clientY:y+height/2}));
        }
        return true;
        """
        webView.callAsyncJavaScript(script, arguments: ["boot": boot], in: nil, in: .page) { result in
            switch result {
            case .success: self.checked = true; self.finish()
            case .failure(let error): fail(String(describing: error as NSError))
            }
        }
    }
}

guard CommandLine.arguments.count == 2,
      let boot = try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as? [String: Any] else {
    fail("expected index.html and boot JSON on stdin")
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let check = Check(boot)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.userContentController.add(check, name: "panel")
let page = WKWebView(frame: CGRect(x: 0, y: 0, width: 600, height: 80), configuration: config)
let window = NSPanel(contentRect: page.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
window.contentView = page
page.navigationDelegate = check
let file = URL(fileURLWithPath: CommandLine.arguments[1])
page.loadFileURL(file, allowingReadAccessTo: file.deletingLastPathComponent())
DispatchQueue.main.asyncAfter(deadline: .now() + 15) { fail("page check timed out, observed revisions \(check.committed)") }
app.run()
