import Capacitor
import UIKit

// A browser blob: URL is not a file on iOS. Hand one protected, app-generated
// file to the system picker. The bridge has no filesystem read or path API.
@objc(MicaFileExport)
public final class MicaFileExport: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    public let identifier = "MicaFileExport"
    public let jsName = "MicaFileExport"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise)
    ]
    private let files = DispatchQueue(label: "mica.file-export")
    private let staging = FileManager.default.temporaryDirectory.appendingPathComponent("MicaExports", isDirectory: true)
    private var pending: CAPPluginCall?
    private weak var picker: UIDocumentPickerViewController?

    public override func load() {
        // A force quit can preempt the delegate's cleanup. Only this directory
        // is ours. Never remove a document at the user's chosen destination.
        files.async { [staging] in try? FileManager.default.removeItem(at: staging) }
    }

    @objc public func save(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.pending == nil, self.canPresent,
                  let filename = call.getString("filename"),
                  filename.range(of: #"^mica-[a-z0-9-]{1,72}\.(csv|json)\z"#, options: .regularExpression) != nil,
                  let content = call.getString("content"), !content.isEmpty else {
                call.reject("File export unavailable.")
                return
            }
            self.pending = call
            self.files.async {
                let url = self.staging.appendingPathComponent(filename)
                do {
                    try FileManager.default.createDirectory(at: self.staging, withIntermediateDirectories: true,
                        attributes: [.protectionKey: FileProtectionType.complete])
                    try Data(content.utf8).write(to: url, options: [.atomic, .completeFileProtection])
                    DispatchQueue.main.async {
                        guard self.canPresent, let host = self.bridge?.viewController else {
                            self.complete(nil)
                            return
                        }
                        let dialog = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
                        self.picker = dialog
                        dialog.delegate = self
                        dialog.presentationController?.delegate = self
                        host.present(dialog, animated: true)
                    }
                } catch {
                    DispatchQueue.main.async { self.complete(nil) }
                }
            }
        }
    }

    private var canPresent: Bool {
        guard let url = bridge?.webView?.url, url.scheme == "capacitor", url.host == "localhost",
              let host = bridge?.viewController, host.presentedViewController == nil,
              host.viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive else { return false }
        return true
    }

    private func complete(_ saved: Bool?) {
        guard let call = pending else { return }
        picker = nil
        pending = nil
        files.async { [staging] in try? FileManager.default.removeItem(at: staging) }
        if let saved = saved { call.resolve(["saved": saved]) }
        else { call.reject("File export unavailable.") }
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        if controller === picker { complete(!urls.isEmpty) }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        if controller === picker { complete(false) }
    }

    public func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        if presentationController.presentedViewController === picker { complete(false) }
    }
}
