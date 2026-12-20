import Foundation
@preconcurrency import Photos
import ExpoModulesCore

public final class NexCamProCameraModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NexCamProCamera")

    AsyncFunction("saveDeferredProxyToPhotos") { (proxyFileUri: String, promise: Promise) in
      let url: URL
      if let parsed = URL(string: proxyFileUri), parsed.isFileURL {
        url = parsed
      } else {
        url = URL(fileURLWithPath: proxyFileUri)
      }

      guard let data = try? Data(contentsOf: url) else {
        promise.resolve(false)
        return
      }

      PHPhotoLibrary.shared().performChanges({
        let request = PHAssetCreationRequest.forAsset()
        if #available(iOS 17.0, *) {
          request.addResource(with: .photoProxy, data: data, options: nil)
        } else {
          request.addResource(with: .photo, data: data, options: nil)
        }
      }) { success, error in
        if let error {
          promise.reject("PHOTOKIT_SAVE_ERROR", error.localizedDescription)
        } else {
          promise.resolve(success)
        }
      }
    }

    View(NexCamProCameraView.self) {
      Events("onCameraReady", "onCapabilitiesChanged", "onCameraError")

      Prop("zoomFactor") { (view: NexCamProCameraView, factor: Double) in
        view.setZoomFactor(CGFloat(factor))
      }

      Prop("flashMode") { (view: NexCamProCameraView, mode: String) in
        view.setFlashMode(mode)
      }

      Prop("resolutionMode") { (view: NexCamProCameraView, mode: String) in
        view.setResolutionMode(mode)
      }

      Prop("exposureBias") { (view: NexCamProCameraView, bias: Double) in
        view.setExposureBias(Float(bias))
      }

      Prop("active") { (view: NexCamProCameraView, isActive: Bool) in
        view.setSessionActive(isActive)
      }

      AsyncFunction("focusAt") { (view: NexCamProCameraView, nx: Double, ny: Double) in
        view.focusAndExpose(atNormalizedPoint: CGPoint(x: nx, y: ny))
      }

      AsyncFunction("takePhoto") { (view: NexCamProCameraView, resolutionMode: String, quality: Double, fastScan: Bool, promise: Promise) in
        view.capturePhoto(
          resolutionMode: resolutionMode,
          quality: quality,
          fastScan: fastScan,
          promise: promise
        )
      }
    }
  }
}
