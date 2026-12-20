import UIKit
@preconcurrency import AVFoundation
import AudioToolbox
import CoreMedia
import ImageIO
import UniformTypeIdentifiers
import ExpoModulesCore

private struct PendingPhotoCapture {
  let promise: Promise
  let resolutionMode: String
  let quality: Double
  let fastScan: Bool
  let previewSize: CGSize
}

public final class NexCamProCameraView: ExpoView {
  public override class var layerClass: AnyClass {
    AVCaptureVideoPreviewLayer.self
  }

  private var previewLayer: AVCaptureVideoPreviewLayer {
    // swiftlint:disable:next force_cast
    layer as! AVCaptureVideoPreviewLayer
  }

  let onCameraReady = EventDispatcher()
  let onCapabilitiesChanged = EventDispatcher()
  let onCameraError = EventDispatcher()

  private let session = AVCaptureSession()
  private let sessionQueue = DispatchQueue(label: "com.nexcam.procamera.session", qos: .userInitiated)
  private let processingQueue = DispatchQueue(
    label: "com.nexcam.procamera.processing",
    qos: .userInitiated,
    autoreleaseFrequency: .workItem
  )

  private var videoDevice: AVCaptureDevice?
  private var videoInput: AVCaptureDeviceInput?
  private var photoOutput: AVCapturePhotoOutput?

  private var isConfigured = false
  private var shouldBeActive = true

  private var wideSwitchOverFactor: CGFloat = 1.0
  private var currentUserZoom: CGFloat = 1.0
  private var currentFlashMode: AVCaptureDevice.FlashMode = .off
  private var currentResolutionMode: String = "24mp"
  private var currentExposureBias: Float = 0.0

  private var dim12MP: CMVideoDimensions?
  private var dim24MP: CMVideoDimensions?
  private var dim48MP: CMVideoDimensions?

  private let captureLock = NSLock()
  private var pendingCapture: PendingPhotoCapture?

  private func setPendingCaptureIfIdle(_ next: PendingPhotoCapture) -> Bool {
    captureLock.lock()
    defer { captureLock.unlock() }
    if pendingCapture != nil { return false }
    pendingCapture = next
    return true
  }

  private func peekPendingCapture() -> PendingPhotoCapture? {
    captureLock.lock()
    defer { captureLock.unlock() }
    return pendingCapture
  }

  private func takePendingCapture() -> PendingPhotoCapture? {
    captureLock.lock()
    defer { captureLock.unlock() }
    let current = pendingCapture
    pendingCapture = nil
    return current
  }

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    previewLayer.session = session
    previewLayer.videoGravity = .resizeAspectFill
    previewLayer.needsDisplayOnBoundsChange = true

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleAppDidBecomeActive),
      name: UIApplication.didBecomeActiveNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleAppWillResignActive),
      name: UIApplication.willResignActiveNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleSubjectAreaDidChange),
      name: AVCaptureDevice.subjectAreaDidChangeNotification,
      object: nil
    )

    sessionQueue.async { [weak self] in
      self?.configureAndStartIfAuthorized()
    }
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
    if session.isRunning {
      session.stopRunning()
    }
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    previewLayer.frame = bounds
    configurePreviewOrientation()
  }

  @objc private func handleAppDidBecomeActive() {
    sessionQueue.async { [weak self] in
      guard let self else { return }
      if !self.isConfigured {
        self.configureAndStartIfAuthorized()
      } else if self.shouldBeActive && !self.session.isRunning {
        self.session.startRunning()
        self.applyZoomOnDevice()
      }
    }
  }

  @objc private func handleAppWillResignActive() {
    sessionQueue.async { [weak self] in
      guard let self else { return }
      if self.session.isRunning {
        self.session.stopRunning()
      }
    }
  }

  @objc private func handleSubjectAreaDidChange() {
    sessionQueue.async { [weak self] in
      guard let self, let device = self.videoDevice else { return }
      do {
        try device.lockForConfiguration()
        defer { device.unlockForConfiguration() }
        let center = CGPoint(x: 0.5, y: 0.5)
        if device.isFocusPointOfInterestSupported {
          device.focusPointOfInterest = center
        }
        if device.isFocusModeSupported(.continuousAutoFocus) {
          device.focusMode = .continuousAutoFocus
        }
        if device.isExposurePointOfInterestSupported {
          device.exposurePointOfInterest = center
        }
        if device.isExposureModeSupported(.continuousAutoExposure) {
          device.exposureMode = .continuousAutoExposure
        }
        device.isSubjectAreaChangeMonitoringEnabled = false
      } catch {
        // Ignore transient focus lock errors
      }
    }
  }

  // MARK: - Props & Commands

  func setSessionActive(_ active: Bool) {
    sessionQueue.async { [weak self] in
      guard let self else { return }
      self.shouldBeActive = active
      if active {
        if !self.isConfigured {
          self.configureAndStartIfAuthorized()
        } else if !self.session.isRunning {
          self.session.startRunning()
          self.applyZoomOnDevice()
        }
      } else if self.session.isRunning {
        self.session.stopRunning()
      }
    }
  }

  func setZoomFactor(_ factor: CGFloat) {
    sessionQueue.async { [weak self] in
      guard let self else { return }
      self.currentUserZoom = max(0.5, min(10.0, factor))
      self.applyZoomOnDevice()
    }
  }

  func setFlashMode(_ mode: String) {
    sessionQueue.async { [weak self] in
      guard let self else { return }
      switch mode {
      case "on":
        self.currentFlashMode = .on
      case "auto":
        self.currentFlashMode = .auto
      default:
        self.currentFlashMode = .off
      }
    }
  }

  func setResolutionMode(_ mode: String) {
    sessionQueue.async { [weak self] in
      self?.currentResolutionMode = mode
    }
  }

  func setExposureBias(_ bias: Float) {
    sessionQueue.async { [weak self] in
      guard let self else { return }
      self.currentExposureBias = bias
      guard let device = self.videoDevice else { return }
      let clamped = max(device.minExposureTargetBias, min(device.maxExposureTargetBias, bias))
      do {
        try device.lockForConfiguration()
        defer { device.unlockForConfiguration() }
        device.setExposureTargetBias(clamped, completionHandler: nil)
      } catch {
        // Ignore transient lock errors
      }
    }
  }

  func focusAndExpose(atNormalizedPoint normPoint: CGPoint) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      let layerPoint = CGPoint(
        x: normPoint.x * self.bounds.width,
        y: normPoint.y * self.bounds.height
      )
      let devicePoint = self.previewLayer.captureDevicePointConverted(fromLayerPoint: layerPoint)

      self.sessionQueue.async { [weak self] in
        guard let self, let device = self.videoDevice else { return }
        do {
          try device.lockForConfiguration()
          defer { device.unlockForConfiguration() }

          if device.isFocusPointOfInterestSupported {
            device.focusPointOfInterest = devicePoint
            if device.isFocusModeSupported(.autoFocus) {
              device.focusMode = .autoFocus
            } else if device.isFocusModeSupported(.continuousAutoFocus) {
              device.focusMode = .continuousAutoFocus
            }
          }

          if device.isExposurePointOfInterestSupported {
            device.exposurePointOfInterest = devicePoint
            if device.isExposureModeSupported(.autoExpose) {
              device.exposureMode = .autoExpose
            } else if device.isExposureModeSupported(.continuousAutoExposure) {
              device.exposureMode = .continuousAutoExposure
            }
          }

          device.isSubjectAreaChangeMonitoringEnabled = true
        } catch {
          // Ignore transient focus lock errors
        }
      }
    }
  }

  func capturePhoto(
    resolutionMode: String,
    quality: Double,
    fastScan: Bool,
    promise: Promise
  ) {
    DispatchQueue.main.async { [weak self] in
      guard let self else {
        promise.reject("CAMERA_DEALLOCATED", "Camera view was released.")
        return
      }
      let currentPreviewSize = self.bounds.size

      self.sessionQueue.async { [weak self] in
        guard let self else {
          promise.reject("CAMERA_DEALLOCATED", "Camera view was released.")
          return
        }
        guard let output = self.photoOutput, let device = self.videoDevice else {
          promise.reject("CAMERA_NOT_READY", "Native Pro Camera is still initializing.")
          return
        }
        let nextPending = PendingPhotoCapture(
          promise: promise,
          resolutionMode: resolutionMode,
          quality: quality,
          fastScan: fastScan,
          previewSize: currentPreviewSize
        )
        guard self.setPendingCaptureIfIdle(nextPending) else {
          promise.reject("CAMERA_BUSY", "A photo capture is already in progress.")
          return
        }

        if let connection = output.connection(with: .video) {
          if #available(iOS 17.0, *) {
            if connection.isVideoRotationAngleSupported(90) {
              connection.videoRotationAngle = 90
            }
          } else if connection.isVideoOrientationSupported {
            connection.videoOrientation = .portrait
          }
        }

        let settings: AVCapturePhotoSettings
        if !fastScan && output.availablePhotoCodecTypes.contains(.hevc) {
          settings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.hevc])
        } else {
          settings = AVCapturePhotoSettings()
        }

        let requestedFlash: AVCaptureDevice.FlashMode = fastScan ? .off : self.currentFlashMode
        if output.supportedFlashModes.contains(requestedFlash) {
          settings.flashMode = requestedFlash
        }

        if fastScan {
          settings.photoQualityPrioritization = .speed
          if let d12 = self.dim12MP, Self.pixelCount(d12) <= Self.pixelCount(output.maxPhotoDimensions) {
            settings.maxPhotoDimensions = d12
          } else {
            settings.maxPhotoDimensions = output.maxPhotoDimensions
          }
        } else {
          settings.photoQualityPrioritization = .quality
          let desired = self.resolveCaptureDimensions(
            for: resolutionMode,
            activeFormat: device.activeFormat,
            outputMax: output.maxPhotoDimensions
          )
          settings.maxPhotoDimensions = desired
        }

        output.capturePhoto(with: settings, delegate: self)
      }
    }
  }

  // MARK: - Session Configuration

  private func configurePreviewOrientation() {
    guard let connection = previewLayer.connection else { return }
    if #available(iOS 17.0, *) {
      if connection.isVideoRotationAngleSupported(90) {
        connection.videoRotationAngle = 90
      }
    } else if connection.isVideoOrientationSupported {
      connection.videoOrientation = .portrait
    }
  }

  private func selectBestRearCamera() -> AVCaptureDevice? {
    let preferredTypes: [AVCaptureDevice.DeviceType] = [
      .builtInTripleCamera,
      .builtInDualWideCamera,
      .builtInDualCamera,
      .builtInWideAngleCamera,
    ]
    let discovery = AVCaptureDevice.DiscoverySession(
      deviceTypes: preferredTypes,
      mediaType: .video,
      position: .back
    )
    for type in preferredTypes {
      if let match = discovery.devices.first(where: { $0.deviceType == type }) {
        return match
      }
    }
    return AVCaptureDevice.default(for: .video)
  }

  private func configureAndStartIfAuthorized() {
    let status = AVCaptureDevice.authorizationStatus(for: .video)
    guard status == .authorized else {
      return
    }

    guard let device = selectBestRearCamera() else {
      DispatchQueue.main.async {
        self.onCameraError(["message": "No rear camera found on this iPhone."])
      }
      return
    }

    session.beginConfiguration()
    session.sessionPreset = .photo

    for existingInput in session.inputs {
      session.removeInput(existingInput)
    }
    for existingOutput in session.outputs {
      session.removeOutput(existingOutput)
    }

    do {
      let input = try AVCaptureDeviceInput(device: device)
      guard session.canAddInput(input) else {
        session.commitConfiguration()
        DispatchQueue.main.async {
          self.onCameraError(["message": "Unable to attach rear camera input."])
        }
        return
      }
      session.addInput(input)
      self.videoDevice = device
      self.videoInput = input
    } catch {
      session.commitConfiguration()
      DispatchQueue.main.async {
        self.onCameraError(["message": "Camera startup error: \(error.localizedDescription)"])
      }
      return
    }

    let output = AVCapturePhotoOutput()
    guard session.canAddOutput(output) else {
      session.commitConfiguration()
      DispatchQueue.main.async {
        self.onCameraError(["message": "Unable to attach photo capture output."])
      }
      return
    }
    session.addOutput(output)
    self.photoOutput = output

    // Unlock Apple's highest quality multi-frame Photonic Engine & Deep Fusion pipeline
    output.maxPhotoQualityPrioritization = .quality

    // Discover supported 12MP / 24MP / 48MP dimensions on this iPhone's active format
    let supportedDims = device.activeFormat.supportedMaxPhotoDimensions
    self.classifySupportedDimensions(supportedDims)
    if let highest = supportedDims.max(by: { Self.pixelCount($0) < Self.pixelCount($1) }) {
      output.maxPhotoDimensions = highest
    }

    if #available(iOS 17.0, *) {
      // Enable Zero Shutter Lag first, then Responsive Capture, then Auto Deferred Delivery
      // (Apple AVFoundation requires isAutoDeferredPhotoDeliveryEnabled = true to deliver 24MP 5712x4284!)
      if output.isZeroShutterLagSupported {
        output.isZeroShutterLagEnabled = true
      }
      if output.isResponsiveCaptureSupported {
        output.isResponsiveCaptureEnabled = true
      }
      if output.isAutoDeferredPhotoDeliverySupported {
        output.isAutoDeferredPhotoDeliveryEnabled = true
      }
    }

    session.commitConfiguration()

    // Compute exact Wide switchover factor AFTER sessionPreset = .photo is committed
    let hasUltraWide = device.constituentDevices.contains { $0.deviceType == .builtInUltraWideCamera }
    if hasUltraWide, let firstSwitch = device.virtualDeviceSwitchOverVideoZoomFactors.first {
      self.wideSwitchOverFactor = CGFloat(truncating: firstSwitch)
    } else {
      self.wideSwitchOverFactor = 1.0
    }

    // Configure continuous native autofocus & auto-exposure
    do {
      try device.lockForConfiguration()
      defer { device.unlockForConfiguration() }
      if device.isFocusModeSupported(.continuousAutoFocus) {
        device.focusMode = .continuousAutoFocus
      }
      if device.isExposureModeSupported(.continuousAutoExposure) {
        device.exposureMode = .continuousAutoExposure
      }
      if device.isSmoothAutoFocusSupported {
        device.isSmoothAutoFocusEnabled = true
      }
    } catch {
      // Non-fatal
    }

    self.isConfigured = true

    if self.shouldBeActive && !self.session.isRunning {
      self.session.startRunning()
    }

    // Apply exact 1x Wide (or requested zoom) AFTER session.startRunning() so iOS never stays on 0.5x Ultra-Wide!
    self.applyZoomOnDevice()

    let capabilities = self.buildCapabilitiesPayload(device: device, hasUltraWide: hasUltraWide)
    DispatchQueue.main.async {
      self.configurePreviewOrientation()
      self.onCapabilitiesChanged(capabilities)
      self.onCameraReady([:])
    }
  }

  private func applyZoomOnDevice() {
    guard let device = videoDevice else { return }
    let desiredDeviceZoom = currentUserZoom * wideSwitchOverFactor
    let minZ = device.minAvailableVideoZoomFactor
    let maxZ = min(device.activeFormat.videoMaxZoomFactor, wideSwitchOverFactor * 10.0)
    let clamped = max(minZ, min(maxZ, desiredDeviceZoom))

    do {
      try device.lockForConfiguration()
      defer { device.unlockForConfiguration() }
      device.videoZoomFactor = clamped
    } catch {
      // Ignore transient lock failures
    }
  }

  private func classifySupportedDimensions(_ dims: [CMVideoDimensions]) {
    let sorted = dims.sorted { Self.pixelCount($0) < Self.pixelCount($1) }
    dim12MP = sorted.last { Self.pixelCount($0) <= 14_500_000 } ?? sorted.first
    dim24MP = sorted.first {
      let px = Self.pixelCount($0)
      return px >= 18_000_000 && px <= 30_000_000
    }
    dim48MP = sorted.last { Self.pixelCount($0) >= 40_000_000 }
  }

  private func resolveCaptureDimensions(
    for mode: String,
    activeFormat: AVCaptureDevice.Format,
    outputMax: CMVideoDimensions
  ) -> CMVideoDimensions {
    let supported = activeFormat.supportedMaxPhotoDimensions
    let maxPixels = Self.pixelCount(outputMax)

    let candidate: CMVideoDimensions?
    switch mode {
    case "48mp":
      candidate = dim48MP ?? dim24MP ?? dim12MP
    case "24mp":
      candidate = dim24MP ?? dim12MP
    default:
      candidate = dim12MP
    }

    if let c = candidate,
       Self.pixelCount(c) <= maxPixels,
       supported.contains(where: { $0.width == c.width && $0.height == c.height }) {
      return c
    }
    return outputMax
  }

  private func buildCapabilitiesPayload(device: AVCaptureDevice, hasUltraWide: Bool) -> [String: Any] {
    var resolutions: [String] = ["12mp"]
    if dim24MP != nil { resolutions.append("24mp") }
    if dim48MP != nil { resolutions.append("48mp") }

    var stops: [Double] = []
    if hasUltraWide { stops.append(0.5) }
    stops.append(1.0)
    stops.append(2.0)

    let switchFactors = device.virtualDeviceSwitchOverVideoZoomFactors.map { Double(truncating: $0) }
    if hasUltraWide, switchFactors.count >= 2 {
      let teleUserMult = (switchFactors[1] / Double(wideSwitchOverFactor)).rounded()
      if teleUserMult >= 3.0 {
        stops.append(teleUserMult)
      }
    } else if !hasUltraWide, let firstTele = switchFactors.first, firstTele >= 2.5 {
      stops.append(firstTele.rounded())
    }

    let maxUserZoom = min(10.0, Double(device.activeFormat.videoMaxZoomFactor / max(1.0, wideSwitchOverFactor)))

    return [
      "hasUltraWide": hasUltraWide,
      "supportedResolutions": resolutions,
      "defaultResolution": dim24MP != nil ? "24mp" : "12mp",
      "opticalZoomStops": stops,
      "maxZoom": maxUserZoom,
      "deviceType": device.deviceType.rawValue,
    ]
  }

  private static func pixelCount(_ d: CMVideoDimensions) -> Int64 {
    Int64(d.width) * Int64(d.height)
  }

  // MARK: - Image Processing & EXIF Preservation

  private func processAndResolve(
    imageData: Data?,
    metadata: [String: Any],
    resolvedDimensions: CMVideoDimensions,
    deferredProxyData: Data?,
    pending: PendingPhotoCapture
  ) {
    processingQueue.async {
      guard let imageData, let rawImage = UIImage(data: imageData), let cgImage = rawImage.cgImage else {
        pending.promise.reject("PHOTO_DECODE_FAILED", "Unable to decode captured iPhone photo.")
        return
      }

      // Crop raw CGImage to match exact viewfinder aspect ratio without rotating all 24MP/48MP pixels in CPU
      let croppedCg: CGImage
      let orientation = rawImage.imageOrientation
      let isRotated =
        orientation == .left ||
        orientation == .right ||
        orientation == .leftMirrored ||
        orientation == .rightMirrored

      let targetAspect = isRotated
        ? CGSize(width: max(1, pending.previewSize.height), height: max(1, pending.previewSize.width))
        : CGSize(width: max(1, pending.previewSize.width), height: max(1, pending.previewSize.height))

      let fullRect = CGRect(x: 0, y: 0, width: cgImage.width, height: cgImage.height)
      let cropRect = AVMakeRect(aspectRatio: targetAspect, insideRect: fullRect).integral

      if abs(cropRect.width - fullRect.width) > 4 || abs(cropRect.height - fullRect.height) > 4,
         let cut = cgImage.cropping(to: cropRect) {
        croppedCg = cut
      } else {
        croppedCg = cgImage
      }

      let finalImage = UIImage(cgImage: croppedCg, scale: 1.0, orientation: orientation)
      let outWidth = finalImage.size.width
      let outHeight = finalImage.size.height

      // Preserve full Apple camera EXIF metadata while updating pixel dimensions & orientation
      let jpegData = Self.encodeJpegPreservingExif(
        cgImage: croppedCg,
        orientation: orientation,
        sourceMetadata: metadata,
        quality: pending.quality
      ) ?? finalImage.jpegData(compressionQuality: CGFloat(pending.quality))

      guard let jpegData else {
        pending.promise.reject("PHOTO_ENCODE_FAILED", "Unable to encode JPEG photo.")
        return
      }

      let tmpDir = FileManager.default.temporaryDirectory
      let photoUrl = tmpDir.appendingPathComponent("nexcam-pro-\(UUID().uuidString).jpg")

      do {
        try jpegData.write(to: photoUrl, options: .atomic)
      } catch {
        pending.promise.reject("PHOTO_WRITE_FAILED", error.localizedDescription)
        return
      }

      // If Apple delivered an iOS 17+ 24MP Deferred Photonic Engine proxy, keep the untouched proxy file
      // so saving Original invokes PhotoKit's full 24MP Photonic Engine finalizer!
      var deferredProxyUri: String? = nil
      if let proxyData = deferredProxyData {
        let proxyUrl = tmpDir.appendingPathComponent("nexcam-24mp-proxy-\(UUID().uuidString).heic")
        if (try? proxyData.write(to: proxyUrl, options: .atomic)) != nil {
          deferredProxyUri = proxyUrl.absoluteString
        }
      }

      let resolvedPixels = Double(resolvedDimensions.width) * Double(resolvedDimensions.height)
      let actualPixels = Double(croppedCg.width) * Double(croppedCg.height)
      let reportedPixels = deferredProxyData != nil ? max(resolvedPixels, actualPixels) : actualPixels
      let megapixels = Int((reportedPixels / 1_000_000.0).rounded())

      let exifDict = (metadata[kCGImagePropertyExifDictionary as String] as? [String: Any]) ?? [:]
      let cleanExif = Self.sanitizeExifDictionary(exifDict)

      var payload: [String: Any] = [
        "uri": photoUrl.absoluteString,
        "width": Int(outWidth.rounded()),
        "height": Int(outHeight.rounded()),
        "megapixels": max(1, megapixels),
        "exif": cleanExif,
      ]
      if let deferredProxyUri {
        payload["deferredProxyUri"] = deferredProxyUri
      }

      pending.promise.resolve(payload)
    }
  }

  private static func encodeJpegPreservingExif(
    cgImage: CGImage,
    orientation: UIImage.Orientation,
    sourceMetadata: [String: Any],
    quality: Double
  ) -> Data? {
    let mutableData = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(
      mutableData,
      UTType.jpeg.identifier as CFString,
      1,
      nil
    ) else {
      return nil
    }

    var props = sourceMetadata
    let exifOrientation = cgOrientationValue(for: orientation)
    props[kCGImagePropertyOrientation as String] = exifOrientation
    props[kCGImageDestinationLossyCompressionQuality as String] = quality

    if var exif = props[kCGImagePropertyExifDictionary as String] as? [String: Any] {
      exif[kCGImagePropertyExifPixelXDimension as String] = cgImage.width
      exif[kCGImagePropertyExifPixelYDimension as String] = cgImage.height
      props[kCGImagePropertyExifDictionary as String] = exif
    }

    CGImageDestinationAddImage(dest, cgImage, props as CFDictionary)
    guard CGImageDestinationFinalize(dest) else {
      return nil
    }
    return mutableData as Data
  }

  private static func cgOrientationValue(for orientation: UIImage.Orientation) -> Int {
    switch orientation {
    case .up: return 1
    case .down: return 3
    case .left: return 8
    case .right: return 6
    case .upMirrored: return 2
    case .downMirrored: return 4
    case .leftMirrored: return 5
    case .rightMirrored: return 7
    @unknown default: return 1
    }
  }

  private static func sanitizeExifDictionary(_ raw: [String: Any]) -> [String: Any] {
    var clean: [String: Any] = [:]
    let keys = [
      "FocalLength",
      "FocalLenIn35mmFilm",
      "FNumber",
      "ExposureTime",
      "ISOSpeedRatings",
      "LensModel",
      "LensMake",
    ]
    for k in keys {
      if let val = raw[k] {
        clean[k] = val
      }
    }
    return clean
  }
}

// MARK: - AVCapturePhotoCaptureDelegate

extension NexCamProCameraView: AVCapturePhotoCaptureDelegate {
  public func photoOutput(
    _ output: AVCapturePhotoOutput,
    willCapturePhotoFor resolvedSettings: AVCaptureResolvedPhotoSettings
  ) {
    if peekPendingCapture()?.fastScan == true {
      AudioServicesDisposeSystemSoundID(1108)
    }
  }

  public func photoOutput(
    _ output: AVCapturePhotoOutput,
    didFinishProcessingPhoto photo: AVCapturePhoto,
    error: Error?
  ) {
    guard let pending = takePendingCapture() else { return }

    if let error {
      pending.promise.reject("PHOTO_CAPTURE_ERROR", error.localizedDescription)
      return
    }

    processAndResolve(
      imageData: photo.fileDataRepresentation(),
      metadata: photo.metadata,
      resolvedDimensions: photo.resolvedSettings.photoDimensions,
      deferredProxyData: nil,
      pending: pending
    )
  }

  @available(iOS 17.0, *)
  public func photoOutput(
    _ output: AVCapturePhotoOutput,
    didFinishCapturingDeferredPhotoProxy deferredPhotoProxy: AVCaptureDeferredPhotoProxy?,
    error: Error?
  ) {
    guard let pending = takePendingCapture() else { return }

    if let error {
      pending.promise.reject("DEFERRED_PHOTO_ERROR", error.localizedDescription)
      return
    }

    guard let proxy = deferredPhotoProxy, let proxyData = proxy.fileDataRepresentation() else {
      pending.promise.reject("DEFERRED_PHOTO_EMPTY", "Empty deferred photo proxy.")
      return
    }

    processAndResolve(
      imageData: proxyData,
      metadata: proxy.metadata,
      resolvedDimensions: proxy.resolvedSettings.photoDimensions,
      deferredProxyData: pending.fastScan ? nil : proxyData,
      pending: pending
    )
  }
}
