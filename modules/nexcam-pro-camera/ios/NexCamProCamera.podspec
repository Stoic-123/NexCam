Pod::Spec.new do |s|
  s.name           = 'NexCamProCamera'
  s.version        = '1.0.0'
  s.summary        = 'Native iOS 24MP/48MP AVFoundation Pro Camera for NexCam'
  s.description    = 'Apple AVFoundation camera module unlocking 24MP/48MP Photonic Engine capture, .quality prioritization, real tap-to-focus, EV bias, and seamless multi-camera optical zoom.'
  s.license        = 'MIT'
  s.author         = 'NexCam'
  s.homepage       = 'https://github.com/nexcam/nexcam'
  s.platforms      = { :ios => '16.4' }
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation', 'Photos', 'ImageIO', 'CoreMedia', 'UniformTypeIdentifiers'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '**/*.{h,m,swift}'
end
