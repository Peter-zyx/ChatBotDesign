import SwiftUI
import AVFoundation

struct Scanner: UIViewControllerRepresentable {
    let onCode: (String) -> Void
    let onError: (String) -> Void
    func makeUIViewController(context: Context) -> ScannerController {
        let controller = ScannerController()
        controller.onCode = onCode; controller.onError = onError
        return controller
    }
    func updateUIViewController(_ uiViewController: ScannerController, context: Context) {}
}

final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onCode: ((String) -> Void)?
    var onError: ((String) -> Void)?
    private let capture = AVCaptureSession()
    private let queue = DispatchQueue(label:"MiniMate.Camera")
    private var preview: AVCaptureVideoPreviewLayer?
    private var delivered = false
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard preview == nil else { return }
        view.backgroundColor = .black
        AVCaptureDevice.requestAccess(for:.video) { [weak self] allowed in
            DispatchQueue.main.async {
                guard let self, self.viewIfLoaded?.window != nil else { return }
                guard allowed else { self.onError?("请在 iPhone 设置中允许 MiniMate 使用相机。"); return }
                self.configure()
            }
        }
    }
    private func configure() {
        guard let camera = AVCaptureDevice.default(for:.video),
              let input = try? AVCaptureDeviceInput(device:camera) else { onError?("这台设备没有可用相机。"); return }
        let output = AVCaptureMetadataOutput()
        guard capture.canAddInput(input) else { onError?("相机暂时不可用。"); return }
        capture.addInput(input)
        guard capture.canAddOutput(output) else { onError?("无法读取二维码。"); return }
        capture.addOutput(output); output.metadataObjectTypes = [.qr]
        output.setMetadataObjectsDelegate(self,queue:.main)
        let layer = AVCaptureVideoPreviewLayer(session:capture)
        layer.videoGravity = .resizeAspectFill; view.layer.addSublayer(layer)
        preview = layer; layer.frame = view.bounds
        queue.async { [capture] in capture.startRunning() }
    }
    override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); preview?.frame = view.bounds }
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated); queue.async { [capture] in capture.stopRunning() }
    }
    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard !delivered, let item = objects.first as? AVMetadataMachineReadableCodeObject, let code = item.stringValue else { return }
        delivered = true; onCode?(code)
    }
}
